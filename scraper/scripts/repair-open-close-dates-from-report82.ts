/**
 * OD-183: one catch-up of `ipos.open_date` and `ipos.close_date` for CLOSED and LISTED IPOs from the
 * dates Chittorgarh's IPO list (report 82) states for the row's own page id.
 *
 * Class (by rule, never a slug list): offering_type = 'IPO', not hidden, status CLOSED or LISTED, the
 * row carries a Chittorgarh page id, and a stored date differs from the list's. Who owns the stored
 * date decides (`lib/timetable-dates-report82-catch-up.ts`): Chittorgarh's own date is replaced; a
 * retired website's date (Moneycontrol) is replaced ONLY with `--replace-retired-website`, which is
 * passed only once the owner has allowed it; an exchange, document, admin or untracked date is kept.
 *
 * The write goes through `IPORepository.updateReportingHolds` (admin hold honoured) and stamps
 * CHITTORGARH provenance with the previous value and source. Status is never written.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/repair-open-close-dates-from-report82.ts
 *   npx tsx scripts/repair-open-close-dates-from-report82.ts --apply --expect-db ipodhan_staging
 * Options: --replace-retired-website; --ipo <uuid[,uuid]>; --report-file <json> (saved rows, no network).
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, IPORepository, configureUtcTimestampParsing } from '@ipodhan/shared';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import { sql } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import logger from '../src/utils/logger.js';
import { REPORT82_CONFIDENCE } from '../src/services/chittorgarh-issue-type-fill.js';
import {
  assertNoSchemaDrift,
  buildIpoScopeCondition,
  collectFlagValues,
  createNoopRedisClient,
  describeIpoScope,
  guardCacheInvalidation,
  openRepairDb,
  readExpectDbFlag,
  resolveIpoScope,
  upsertFieldSource,
  writeLedgerFile,
  type RepairLedgerFieldChange,
} from './lib/repair-tool.js';
import { fetchReport82CurrentYear } from './lib/chittorgarh-report82-discovery.js';
import { chittorgarhPageIdOf } from './lib/issue-size-report82-catch-up.js';
import { report82Years } from './repair-issue-size-from-report82.js';
import {
  DATES_CATCH_UP_TOOL as TOOL,
  collectWindowsByPageId,
  decideDatesCatchUp,
  type DateDecision,
  type DatesInput,
  type ReferenceWindow,
} from './lib/timetable-dates-report82-catch-up.js';

configureUtcTimestampParsing();

const CATEGORIES = ['mainboard', 'sme'] as const;
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
const day = (v: unknown) => (v ? String(v).slice(0, 10) : null);

interface DbRow {
  id: string;
  slug: string;
  status: string;
  openDate: string | null;
  closeDate: string | null;
  listingDate: string | null;
  verifierUrl: string | null;
  openSource: string | null;
  openLineage: unknown;
  closeSource: string | null;
  closeLineage: unknown;
  openWitnesses: unknown;
  closeWitnesses: unknown;
  openProtected: boolean;
  closeProtected: boolean;
  [lockFact: string]: unknown;
}

async function loadWindows(reportFile: string | undefined): Promise<{ windows: Map<string, ReferenceWindow>; reportRows: number }> {
  let all: Array<Record<string, unknown>> = [];
  if (reportFile) {
    all = JSON.parse(fs.readFileSync(reportFile, 'utf8')) as Array<Record<string, unknown>>;
  } else {
    for (const year of report82Years()) {
      for (const category of CATEGORIES) {
        const rows = (await fetchReport82CurrentYear(category, year)) as Array<Record<string, unknown>>;
        if (rows.length === 0) throw new Error(`report 82 ${year} ${category} returned no rows; refusing a partial list`);
        all.push(...rows);
      }
    }
  }
  return { windows: collectWindowsByPageId(all), reportRows: all.length };
}

const provenanceJoin = (alias: string, field: string) => sql.raw(
  `LEFT JOIN field_sources ${alias} ON ${alias}.ipo_id = i.id AND ${alias}.table_name = 'ipos' AND ${alias}.field_name = '${field}' AND ${alias}.row_key = ''`
);
const protectedExpr = (field: string) => sql.raw(
  `EXISTS (SELECT 1 FROM field_protection_metadata p WHERE p.ipo_id = i.id AND p.table_name = 'ipos' AND p.field_name = '${field}' AND p.is_protected)`
);

async function loadRows(ipoIds: readonly string[]): Promise<DbRow[]> {
  const scope = buildIpoScopeCondition(ipoIds, 'i.id') ?? sql`TRUE`;
  return rowsOf<DbRow>(
    await db.execute(sql`
      SELECT i.id, i.slug, i.status::text AS status, i.open_date::text AS "openDate", i.close_date::text AS "closeDate",
             i.listing_date::text AS "listingDate", i.verifier_url AS "verifierUrl",
             o.source::text AS "openSource", o.data_lineage AS "openLineage", o.witnesses AS "openWitnesses",
             c.source::text AS "closeSource", c.data_lineage AS "closeLineage", c.witnesses AS "closeWitnesses",
             ${scraperWriteBlockSqlColumns()},
             ${protectedExpr('openDate')} AS "openProtected", ${protectedExpr('closeDate')} AS "closeProtected"
        FROM ipos i
        ${provenanceJoin('o', 'openDate')}
        ${provenanceJoin('c', 'closeDate')}
       WHERE i.offering_type = 'IPO' AND i.hidden_at IS NULL AND i.status IN ('CLOSED', 'LISTED') AND ${scope}
       ORDER BY i.slug`)
  );
}

function inputOf(row: DbRow, reference: ReferenceWindow | undefined, duplicatePageId: boolean, today: string, replaceRetiredWebsite: boolean): DatesInput {
  const locked = scraperWriteBlockedRaw(row as never).blocked;
  return {
    hasPageId: !!chittorgarhPageIdOf(row.verifierUrl),
    duplicatePageId,
    reference,
    open: { stored: day(row.openDate), source: row.openSource, lineage: row.openLineage, held: locked || row.openProtected, witnesses: row.openWitnesses },
    close: { stored: day(row.closeDate), source: row.closeSource, lineage: row.closeLineage, held: locked || row.closeProtected, witnesses: row.closeWitnesses },
    listingDate: day(row.listingDate),
    today,
    replaceRetiredWebsite,
  };
}

/** One IPO, one transaction: re-read row and provenance under lock, decide again, write through the repository. */
export async function applyRow(
  row: DbRow, planned: DateDecision[], reference: ReferenceWindow, pageId: string, redis: unknown, readAt: string, today: string, replaceRetiredWebsite: boolean
): Promise<RepairLedgerFieldChange[] | null> {
  return db.transaction(async (tx) => {
    const lockedRow = rowsOf<{ id: string }>(await tx.execute(sql`SELECT id::text AS id FROM ipos WHERE id = ${row.id} FOR UPDATE`))[0];
    if (!lockedRow) return null;
    await tx.execute(sql`SELECT id FROM field_sources WHERE ipo_id = ${row.id} AND table_name = 'ipos' AND field_name IN ('openDate', 'closeDate') AND row_key = '' FOR UPDATE`);
    const cur = rowsOf<DbRow>(
      await tx.execute(sql`
        SELECT i.id, i.slug, i.status::text AS status, i.open_date::text AS "openDate", i.close_date::text AS "closeDate",
               i.listing_date::text AS "listingDate", i.verifier_url AS "verifierUrl",
               o.source::text AS "openSource", o.data_lineage AS "openLineage", o.witnesses AS "openWitnesses",
               c.source::text AS "closeSource", c.data_lineage AS "closeLineage", c.witnesses AS "closeWitnesses",
               ${scraperWriteBlockSqlColumns()},
               ${protectedExpr('openDate')} AS "openProtected", ${protectedExpr('closeDate')} AS "closeProtected"
          FROM ipos i
          ${provenanceJoin('o', 'openDate')}
          ${provenanceJoin('c', 'closeDate')}
         WHERE i.id = ${row.id} AND i.offering_type = 'IPO' AND i.hidden_at IS NULL AND i.status IN ('CLOSED', 'LISTED')`)
    )[0];
    if (!cur || chittorgarhPageIdOf(cur.verifierUrl) !== pageId) return null;
    const again = decideDatesCatchUp(inputOf(cur, reference, false, today, replaceRetiredWebsite));
    const same = again.every((d, i) => d.verdict === planned[i].verdict && d.reference === planned[i].reference);
    const writes = again.filter((d) => d.verdict === 'WRITE' && d.reference);
    if (!same || writes.length === 0) return null;

    const patch: Record<string, string> = {};
    for (const w of writes) patch[w.field] = w.reference as string;
    const { dropped } = await new IPORepository(tx as never, redis as never).updateReportingHolds(row.id, patch as never, { honourProtection: { source: TOOL } });
    if (dropped.length > 0) throw new Error(`dates of ${row.slug} are held by an admin (${dropped.join(', ')}); nothing written`);
    const now = rowsOf<{ openDate: string | null; closeDate: string | null }>(
      await tx.execute(sql`SELECT open_date::text AS "openDate", close_date::text AS "closeDate" FROM ipos WHERE id = ${row.id}`)
    )[0];
    const changes: RepairLedgerFieldChange[] = [];
    for (const w of writes) {
      const before = day(w.field === 'openDate' ? cur.openDate : cur.closeDate);
      if (day(now?.[w.field]) !== w.reference) throw new Error(`${w.field} of ${row.slug} was not stored; nothing written`);
      const replacedSource = w.field === 'openDate' ? cur.openSource : cur.closeSource;
      const upserted = await upsertFieldSource(tx, {
        ipoId: row.id,
        fieldName: w.field,
        source: 'CHITTORGARH',
        confidence: REPORT82_CONFIDENCE,
        previousValue: before,
        dataLineage: { tool: TOOL, od: 'OD-183', method: 'CHITTORGARH_REPORT_82', pageId, readAt, replacedSource },
        updatedBy: TOOL,
      });
      if (upserted.changes.length === 0) throw new Error(`provenance row of ${row.slug} ${w.field} was not updated; nothing written`);
      changes.push({ table: 'ipos', rowKey: row.id, field: w.field === 'openDate' ? 'open_date' : 'close_date', before, after: w.reference }, ...upserted.changes);
    }
    return changes;
  });
}

async function main(): Promise<number> {
  const APPLY = process.argv.includes('--apply');
  const replaceRetiredWebsite = process.argv.includes('--replace-retired-website');
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${TOOL} (OD-183) ${APPLY ? 'APPLY' : 'DRY-RUN'} retired-website dates: ${replaceRetiredWebsite ? 'REPLACED' : 'kept'}`);
  if (APPLY && !expectDb) {
    console.error(`${TOOL}: --apply needs --expect-db <name>; refusing.`);
    return 1;
  }
  const ipoScope = resolveIpoScope(process.argv, '--ipo');
  if (ipoScope.invalid.length > 0 || ipoScope.unusable) {
    console.error(`${TOOL}: --ipo needs valid uuids (${ipoScope.invalid.join(', ') || 'none parsed'}); refusing rather than run on all IPOs.`);
    return 2;
  }
  const { dbName } = await openRepairDb(db, { apply: APPLY, allowProd: process.argv.includes('--allow-prod'), toolName: TOOL, expectDb });
  await assertNoSchemaDrift(db, { apply: APPLY, toolName: TOOL });

  const readAt = new Date().toISOString();
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const { windows, reportRows } = await loadWindows(collectFlagValues(process.argv, '--report-file')[0]);
  if (windows.size === 0) throw new Error('report 82 gave no usable row; refusing to judge any IPO against an empty list');
  // Page ids are counted over EVERY stored row, so a duplicate outside --ipo or outside the class still blocks.
  const pageIdCount = new Map<string, number>();
  for (const r of rowsOf<{ verifierUrl: string | null }>(await db.execute(sql`SELECT verifier_url AS "verifierUrl" FROM ipos WHERE verifier_url IS NOT NULL`))) {
    const id = chittorgarhPageIdOf(r.verifierUrl);
    if (id) pageIdCount.set(id, (pageIdCount.get(id) ?? 0) + 1);
  }
  const rows = await loadRows(ipoScope.ipoIds);
  console.log(`scope = ${describeIpoScope(ipoScope.ipoIds)}`);
  console.log(`db=${dbName} rows in class scope (IPO, CLOSED or LISTED, not hidden)=${rows.length} report rows=${reportRows} list pages=${windows.size} today(IST)=${today}`);

  const guard = APPLY ? guardCacheInvalidation({ dbName, toolName: TOOL, keys: ['ipo:detail:*', 'ipo:list:*', 'ipo:search:*'] }) : { blocked: true };
  const redis = guard.blocked ? createNoopRedisClient() : getRedisClient();

  const counts: Record<string, number> = {};
  const changes: RepairLedgerFieldChange[] = [];
  let written = 0;
  let skipped = 0;
  let failed = 0;
  for (const row of rows) {
    const pageId = chittorgarhPageIdOf(row.verifierUrl);
    const reference = pageId ? windows.get(pageId) : undefined;
    const decisions = decideDatesCatchUp(inputOf(row, reference, !!pageId && (pageIdCount.get(pageId) ?? 0) > 1, today, replaceRetiredWebsite));
    for (const d of decisions) {
      counts[d.verdict] = (counts[d.verdict] ?? 0) + 1;
      if (d.verdict === 'NOOP_SAME' || d.verdict === 'NO_PAGE_ID') continue;
      const stored = d.field === 'openDate' ? day(row.openDate) : day(row.closeDate);
      const source = d.field === 'openDate' ? row.openSource : row.closeSource;
      console.log(`${d.verdict.padEnd(20)} ${row.slug} [${row.status}] ${d.field} stored ${stored ?? 'none'} (${source ?? 'no source'}) list ${d.reference ?? 'none'}: ${d.reason}`);
    }
    const writes = decisions.filter((d) => d.verdict === 'WRITE');
    if (writes.length === 0 || !pageId || !reference || reference === 'AMBIGUOUS') continue;
    if (!APPLY) {
      for (const w of writes) changes.push({ table: 'ipos', rowKey: row.id, field: w.field === 'openDate' ? 'open_date' : 'close_date', before: w.field === 'openDate' ? day(row.openDate) : day(row.closeDate), after: w.reference });
      continue;
    }
    try {
      const done = await applyRow(row, decisions, reference, pageId, redis, readAt, today, replaceRetiredWebsite);
      if (!done) {
        skipped++;
        logger.warn({ slug: row.slug, ipoId: row.id }, `${TOOL}: row or its provenance changed since it was read, skipped`);
        continue;
      }
      changes.push(...done);
      written++;
    } catch (e) {
      failed++;
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error({ slug: row.slug, ipoId: row.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${TOOL} write failed`);
    }
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const ledger = writeLedgerFile(path.join(here, 'state', `${TOOL}-${dbName}-${APPLY ? 'apply' : 'dryrun'}-${Date.now()}.json`), {
    tool: TOOL,
    mode: APPLY ? 'apply' : 'dry-run',
    generatedAt: readAt,
    changes,
    dbName,
    counts,
    replaceRetiredWebsite,
  });
  console.log(`verdicts (per date field): ${JSON.stringify(counts)}`);
  console.log(`ledger ${ledger}; IPOs written ${written}; changed since read ${skipped}; failed ${failed}${APPLY ? '' : ' (dry run, nothing written)'}`);
  return failed > 0 ? 2 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main()
    .then((code) => process.exit(code))
    .catch((e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error({ error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${TOOL} crashed`);
      process.exit(2);
    });
}
