/**
 * OD-182: give a stored IPO row that holds no Chittorgarh page link its link, read from Chittorgarh's
 * IPO list (report 82). The live cycle writes the link only while an IPO is UPCOMING or OPEN and the
 * list scraper sees it; a row first stored from an exchange, or after the issue closed, never gets
 * one, and every page-id-keyed tool (issue size catch-up OD-181, fresh/OFS and issue-type fills)
 * then passes it by.
 *
 * Class (by rule, never a slug list): offering_type = 'IPO', not hidden, offering not ended, no
 * chittorgarh.com page id in `verifier_url`. Linked only when the folded company name AND the open
 * date agree with exactly one list row (or, OD-185, the stored open AND close dates are both exactly
 * one day before that row's), and that page belongs to no other row
 * (`lib/chittorgarh-page-link-plan.ts`). Writes the link through
 * `IPORepository.updateDocumentSourceHints` (admin hold honoured) and the CG_PAGE_ID source key
 * through `recordSourceKeys` (OD-85), in one transaction per row. Writes no field value.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/link-chittorgarh-page-from-report82.ts
 *   npx tsx scripts/link-chittorgarh-page-from-report82.ts --apply --expect-db ipodhan_staging
 * Options: --ipo <uuid[,uuid]> limits the rows; --report-file <json> reads saved report rows, no network.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, IPORepository, configureUtcTimestampParsing } from '@ipodhan/shared';
import { recordSourceKeys } from '@ipodhan/shared/repositories';
import { foldCompanyIdentity } from '@ipodhan/shared/utils/company-identity-fold';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import { sql } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import logger from '../src/utils/logger.js';
import { extractHrefFromAnchor, extractTextFromAnchor } from '../src/scrapers/chittorgarh-scraper.js';
import { openDateFromRecord } from '../src/scrapers/chittorgarh-report82-fields.js';
import {
  assertNoSchemaDrift,
  collectFlagValues,
  createNoopRedisClient,
  describeIpoScope,
  guardCacheInvalidation,
  openRepairDb,
  readExpectDbFlag,
  resolveIpoScope,
  writeLedgerFile,
  type RepairLedgerFieldChange,
} from './lib/repair-tool.js';
import { fetchReport82CurrentYear } from './lib/chittorgarh-report82-discovery.js';
import { report82Years } from './repair-issue-size-from-report82.js';
import { isoDay } from './lib/timetable-dates-report82-catch-up.js';
import { PAGE_LINK_TOOL, collectReportPages, pageIdOfLink, planPageLinks, windowAgreement, type ReportPage, type StoredRow } from './lib/chittorgarh-page-link-plan.js';

configureUtcTimestampParsing();

const CATEGORIES = ['mainboard', 'sme'] as const;
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);

async function loadPages(reportFile: string | undefined): Promise<{ pages: ReportPage[]; reportRows: number }> {
  let all: Array<Record<string, unknown>> = [];
  if (reportFile) {
    all = JSON.parse(fs.readFileSync(reportFile, 'utf8')) as Array<Record<string, unknown>>;
  } else {
    for (const year of report82Years()) {
      for (const category of CATEGORIES) all.push(...((await fetchReport82CurrentYear(category, year)) as Array<Record<string, unknown>>));
    }
  }
  return { pages: collectReportPages(all, { href: extractHrefFromAnchor, text: extractTextFromAnchor, openDate: openDateFromRecord, closeDate: (r) => isoDay(r['~IssueCloseDate']) }), reportRows: all.length };
}

/** Every stored row (linked, hidden and non-IPO too: they say which pages are taken or contested). `--ipo` narrows decisions only. */
async function loadRows(): Promise<StoredRow[]> {
  const raw = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT i.id::text AS id, i.slug, i.company_name AS "companyName", i.status::text AS status,
             i.open_date::text AS "openDate", i.close_date::text AS "closeDate", i.verifier_url AS "verifierUrl",
             ${scraperWriteBlockSqlColumns()},
             EXISTS (SELECT 1 FROM field_protection_metadata p
                      WHERE p.ipo_id = i.id AND p.table_name = 'ipos' AND p.field_name = 'verifierUrl' AND p.is_protected) AS protected,
             (i.offering_type = 'IPO' AND i.hidden_at IS NULL) AS "inScope"
        FROM ipos i
       ORDER BY i.slug`)
  );
  return raw.map((r) => ({
    id: String(r.id),
    slug: String(r.slug),
    companyName: String(r.companyName ?? ''),
    status: String(r.status),
    openDate: r.openDate ? String(r.openDate).slice(0, 10) : null,
    closeDate: r.closeDate ? String(r.closeDate).slice(0, 10) : null,
    verifierUrl: (r.verifierUrl as string | null) ?? null,
    held: Boolean(r.protected) || scraperWriteBlockedRaw(r as never).blocked,
    inScope: Boolean(r.inScope),
  }));
}

async function loadKeys(): Promise<{ bound: Map<string, string>; rowsWithKey: Set<string> }> {
  const res = rowsOf<{ ipoId: string; value: string | null }>(
    await db.execute(sql`SELECT ipo_id::text AS "ipoId", binding_value AS value FROM ipo_source_keys
      WHERE source = 'CHITTORGARH' AND key_type = 'CG_PAGE_ID'`)
  );
  return {
    bound: new Map(res.filter((r) => r.value).map((r) => [r.value as string, r.ipoId])),
    rowsWithKey: new Set(res.map((r) => r.ipoId)),
  };
}

/** One row, one transaction: re-read under lock, bind the key (refuses a page another row holds), write the link. */
export async function applyLink(row: StoredRow, page: ReportPage, redis: unknown): Promise<RepairLedgerFieldChange[] | null> {
  return db.transaction(async (tx) => {
    const cur = rowsOf<{ verifierUrl: string | null; openDate: string | null; closeDate: string | null; status: string; live: boolean }>(
      await tx.execute(sql`SELECT verifier_url AS "verifierUrl", open_date::text AS "openDate", close_date::text AS "closeDate", status::text AS status,
        (offering_type = 'IPO' AND hidden_at IS NULL) AS live FROM ipos WHERE id = ${row.id} FOR UPDATE`)
    )[0];
    if (!cur || !cur.live || cur.verifierUrl || cur.status !== row.status || (cur.openDate ?? '').slice(0, 10) !== row.openDate) return null;
    // The plan was made on the stored window; a window that moved since is planned again on the next run.
    if (!windowAgreement({ openDate: row.openDate, closeDate: cur.closeDate ? cur.closeDate.slice(0, 10) : null }, page)) return null;
    // Same shapes `chittorgarhPageId` accepts: the id may end the URL or be followed by / ? #.
    const taken = rowsOf<{ id: string }>(
      await tx.execute(sql`SELECT id::text AS id FROM ipos WHERE id <> ${row.id} AND verifier_url ~* ${`chittorgarh\\.com/ipo/[^/?#]+/${page.pageId}([/?#]|$)`} LIMIT 1`)
    );
    const ownKey = rowsOf<{ id: string }>(
      await tx.execute(sql`SELECT id::text AS id FROM ipo_source_keys WHERE ipo_id = ${row.id} AND source = 'CHITTORGARH' AND key_type = 'CG_PAGE_ID' LIMIT 1`)
    );
    if (taken.length > 0 || ownKey.length > 0) return null;
    const keys = await recordSourceKeys(
      tx as never,
      row.id,
      [{ source: 'CHITTORGARH', keyType: 'CG_PAGE_ID', keyValue: page.pageId, recordOpenDate: page.openDate }],
      { boundVia: 'NAME', boundBy: PAGE_LINK_TOOL }
    );
    await new IPORepository(tx as never, redis as never).updateDocumentSourceHints(row.id, { verifierUrl: page.url });
    const now = rowsOf<{ verifierUrl: string | null }>(await tx.execute(sql`SELECT verifier_url AS "verifierUrl" FROM ipos WHERE id = ${row.id}`))[0];
    // An admin hold drops the link silently; the key must not stay bound without it.
    if (now?.verifierUrl !== page.url) throw new Error(`page link of ${row.slug} was not stored (held by an admin); nothing written`);
    return [
      { table: 'ipos', rowKey: row.id, field: 'verifier_url', before: cur.verifierUrl, after: page.url },
      ...keys.insertedIds.map((id) => ({ table: 'ipo_source_keys', rowKey: id, field: '(row)', before: null, after: `CHITTORGARH CG_PAGE_ID ${page.pageId}` })),
    ];
  });
}

async function main(): Promise<number> {
  const APPLY = process.argv.includes('--apply');
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${PAGE_LINK_TOOL} (OD-182, OD-185) ${APPLY ? 'APPLY' : 'DRY-RUN'}`);
  if (APPLY && !expectDb) {
    console.error(`${PAGE_LINK_TOOL}: --apply needs --expect-db <name>; refusing.`);
    return 1;
  }
  const ipoScope = resolveIpoScope(process.argv, '--ipo');
  if (ipoScope.invalid.length > 0 || ipoScope.unusable) {
    console.error(`${PAGE_LINK_TOOL}: --ipo needs valid uuids (${ipoScope.invalid.join(', ') || 'none parsed'}); refusing rather than run on all IPOs.`);
    return 2;
  }
  const { dbName } = await openRepairDb(db, { apply: APPLY, allowProd: process.argv.includes('--allow-prod'), toolName: PAGE_LINK_TOOL, expectDb });
  await assertNoSchemaDrift(db, { apply: APPLY, toolName: PAGE_LINK_TOOL });

  const readAt = new Date().toISOString();
  const { pages, reportRows } = await loadPages(collectFlagValues(process.argv, '--report-file')[0]);
  if (pages.length === 0) throw new Error('report 82 gave no usable page; refusing to judge any row against an empty list');
  const rows = await loadRows();
  const only = new Set(ipoScope.ipoIds);
  const keys = await loadKeys();
  const decisions = planPageLinks(rows, pages, keys.bound, foldCompanyIdentity, keys.rowsWithKey).filter((d) => only.size === 0 || only.has(d.row.id));
  console.log(`scope = ${describeIpoScope(ipoScope.ipoIds)}`);
  console.log(`db=${dbName} stored rows=${rows.length} without a page link=${decisions.length} report rows=${reportRows} list pages=${pages.length}`);

  const guard = APPLY ? guardCacheInvalidation({ dbName, toolName: PAGE_LINK_TOOL, keys: ['ipo:detail:*'] }) : { blocked: true };
  const redis = guard.blocked ? createNoopRedisClient() : getRedisClient();

  const counts: Record<string, number> = {};
  const changes: RepairLedgerFieldChange[] = [];
  let written = 0;
  let skipped = 0;
  let failed = 0;
  for (const d of decisions) {
    counts[d.verdict] = (counts[d.verdict] ?? 0) + 1;
    console.log(`${d.verdict.padEnd(17)} ${d.row.slug} [${d.row.status}] "${d.row.companyName}" open ${d.row.openDate ?? 'none'}${d.page ? ` -> "${d.page.name}" ${d.page.url}` : ''}: ${d.reason}`);
    if (d.verdict !== 'LINK' || !d.page) continue;
    if (!APPLY) {
      changes.push({ table: 'ipos', rowKey: d.row.id, field: 'verifier_url', before: d.row.verifierUrl, after: d.page.url });
      continue;
    }
    try {
      const done = await applyLink(d.row, d.page, redis);
      if (!done) {
        skipped++;
        logger.warn({ slug: d.row.slug, ipoId: d.row.id }, `${PAGE_LINK_TOOL}: row changed since it was read or the page is now taken, skipped`);
        continue;
      }
      changes.push(...done);
      written++;
    } catch (e) {
      failed++;
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error({ slug: d.row.slug, ipoId: d.row.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${PAGE_LINK_TOOL} write failed`);
    }
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const ledger = writeLedgerFile(path.join(here, 'state', `${PAGE_LINK_TOOL}-${dbName}-${APPLY ? 'apply' : 'dryrun'}-${Date.now()}.json`), {
    tool: PAGE_LINK_TOOL,
    mode: APPLY ? 'apply' : 'dry-run',
    generatedAt: readAt,
    changes,
    dbName,
    counts,
  });
  console.log(`verdicts: ${JSON.stringify(counts)}`);
  console.log(`ledger ${ledger}; linked ${written}; changed since read ${skipped}; failed ${failed}${APPLY ? '' : ' (dry run, nothing written)'}`);
  return failed > 0 ? 2 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main()
    .then((code) => process.exit(code))
    .catch((e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error({ error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${PAGE_LINK_TOOL} crashed`);
      process.exit(2);
    });
}
