/**
 * OD-184: one catch-up of `ipos.price_range_min` and `ipos.price_range_max` for CLOSED and LISTED
 * IPOs from the band Chittorgarh's own detail page states for the row's page id.
 *
 * Class (by rule, never a slug list): offering_type = 'IPO', not hidden, status CLOSED or LISTED, the
 * row carries a Chittorgarh page id, and an end of the band is blank, a book-built band is stored
 * with floor equal to cap, or the list's final price is not the stored cap. Only those rows have
 * their detail page read. Who owns the stored value decides
 * (`lib/price-band-chittorgarh-catch-up.ts`): a blank is filled, Chittorgarh's own figure is
 * replaced, an exchange, document, admin, other-source or untracked value is kept.
 *
 * The write goes through `IPORepository.updateReportingHolds` (admin hold honoured) and stamps
 * CHITTORGARH provenance with the previous value and source.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/repair-price-band-from-chittorgarh-detail.ts
 *   npx tsx scripts/repair-price-band-from-chittorgarh-detail.ts --apply --expect-db ipodhan_staging
 * Options: --ipo <uuid[,uuid]>; --report-file <json> (saved list rows) with --pages-dir <dir>
 * (saved detail pages named <page id>.html), no network.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, IPORepository, configureUtcTimestampParsing } from '@ipodhan/shared';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import { sql } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import logger from '../src/utils/logger.js';
import { fetchChittorgarhDetailHtml } from '../src/scrapers/chittorgarh-detail-sector.js';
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
import { unsafeSetForTool } from './lib/unsafe-link-for-tools.js';
import { fetchReport82CurrentYear } from './lib/chittorgarh-report82-discovery.js';
import { chittorgarhPageIdOf } from './lib/issue-size-report82-catch-up.js';
import { report82Years } from './repair-issue-size-from-report82.js';
import {
  PRICE_BAND_CATCH_UP_TOOL as TOOL,
  collectListPriceByPageId,
  decidePriceBandCatchUp,
  extractPriceBandFromDetailHtml,
  isPriceBandCandidate,
  type PageBand,
  type PriceBandInput,
  type PriceDecision,
} from './lib/price-band-chittorgarh-catch-up.js';

configureUtcTimestampParsing();

const CATEGORIES = ['mainboard', 'sme'] as const;
/** The detail page is Chittorgarh's own statement; the same trust as its list. */
const DETAIL_CONFIDENCE = 60;
const PAGE_READ_GAP_MS = 1500;
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
const int = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const COLUMN = { priceRangeMin: 'price_range_min', priceRangeMax: 'price_range_max' } as const;
const isWrite = (d: PriceDecision) => d.verdict === 'WRITE' || d.verdict === 'FILL';

interface DbRow {
  id: string;
  slug: string;
  status: string;
  priceRangeMin: number | null;
  priceRangeMax: number | null;
  faceValue: number | null;
  issueType: string | null;
  verifierUrl: string | null;
  minSource: string | null;
  minLineage: unknown;
  minWitnesses: unknown;
  maxSource: string | null;
  maxLineage: unknown;
  maxWitnesses: unknown;
  minProtected: boolean;
  maxProtected: boolean;
  [lockFact: string]: unknown;
}

async function loadListPrices(reportFile: string | undefined): Promise<{ prices: Map<string, number | null>; reportRows: number; records: Array<Record<string, unknown>> }> {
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
  return { prices: collectListPriceByPageId(all, (href) => chittorgarhPageIdOf(href ?? null)), reportRows: all.length, records: all };
}

const provenanceJoin = (alias: string, field: string) => sql.raw(
  `LEFT JOIN field_sources ${alias} ON ${alias}.ipo_id = i.id AND ${alias}.table_name = 'ipos' AND ${alias}.field_name = '${field}' AND ${alias}.row_key = ''`
);
const protectedExpr = (field: string) => sql.raw(
  `EXISTS (SELECT 1 FROM field_protection_metadata p WHERE p.ipo_id = i.id AND p.table_name = 'ipos' AND p.field_name = '${field}' AND p.is_protected)`
);
const selectRow = () => sql`
  SELECT i.id, i.slug, i.status::text AS status, i.price_range_min AS "priceRangeMin", i.price_range_max AS "priceRangeMax",
         i.face_value AS "faceValue", i.verifier_url AS "verifierUrl",
         (SELECT d.issue_type::text FROM ipo_details d WHERE d.ipo_id = i.id LIMIT 1) AS "issueType",
         lo.source::text AS "minSource", lo.data_lineage AS "minLineage", lo.witnesses AS "minWitnesses",
         hi.source::text AS "maxSource", hi.data_lineage AS "maxLineage", hi.witnesses AS "maxWitnesses",
         ${scraperWriteBlockSqlColumns()},
         ${protectedExpr('priceRangeMin')} AS "minProtected", ${protectedExpr('priceRangeMax')} AS "maxProtected"
    FROM ipos i
    ${provenanceJoin('lo', 'priceRangeMin')}
    ${provenanceJoin('hi', 'priceRangeMax')}
   WHERE i.offering_type = 'IPO' AND i.hidden_at IS NULL AND i.status IN ('CLOSED', 'LISTED')`;

async function loadRows(ipoIds: readonly string[]): Promise<DbRow[]> {
  const scope = buildIpoScopeCondition(ipoIds, 'i.id') ?? sql`TRUE`;
  return rowsOf<DbRow>(await db.execute(sql`${selectRow()} AND ${scope} ORDER BY i.slug`));
}

type PageAnswer = PageBand | null | 'FETCH_FAILED' | undefined;

function inputOf(row: DbRow, listPrice: number | null, duplicatePageId: boolean, page: PageAnswer): PriceBandInput {
  const locked = scraperWriteBlockedRaw(row as never).blocked;
  return {
    hasPageId: !!chittorgarhPageIdOf(row.verifierUrl),
    duplicatePageId,
    issueType: row.issueType,
    listPrice,
    faceValue: int(row.faceValue),
    min: { stored: int(row.priceRangeMin), source: row.minSource, lineage: row.minLineage, held: locked || row.minProtected, witnesses: row.minWitnesses },
    max: { stored: int(row.priceRangeMax), source: row.maxSource, lineage: row.maxLineage, held: locked || row.maxProtected, witnesses: row.maxWitnesses },
    page,
  };
}

/** One IPO, one transaction: re-read row and provenance under lock, decide again, write through the repository. */
export async function applyRow(
  row: DbRow, planned: PriceDecision[], listPrice: number | null, page: PageBand, pageId: string, redis: unknown, readAt: string
): Promise<RepairLedgerFieldChange[] | null> {
  return db.transaction(async (tx) => {
    const lockedRow = rowsOf<{ id: string }>(await tx.execute(sql`SELECT id::text AS id FROM ipos WHERE id = ${row.id} FOR UPDATE`))[0];
    if (!lockedRow) return null;
    await tx.execute(sql`SELECT id FROM field_sources WHERE ipo_id = ${row.id} AND table_name = 'ipos' AND field_name IN ('priceRangeMin', 'priceRangeMax') AND row_key = '' FOR UPDATE`);
    const cur = rowsOf<DbRow>(await tx.execute(sql`${selectRow()} AND i.id = ${row.id}`))[0];
    if (!cur || chittorgarhPageIdOf(cur.verifierUrl) !== pageId) return null;
    const again = decidePriceBandCatchUp(inputOf(cur, listPrice, false, page));
    const same = again.every((d, i) => d.verdict === planned[i].verdict && d.reference === planned[i].reference);
    const writes = again.filter((d) => isWrite(d) && d.reference !== null);
    if (!same || writes.length === 0) return null;

    const patch: Record<string, number> = {};
    for (const w of writes) patch[w.field] = w.reference as number;
    const { dropped } = await new IPORepository(tx as never, redis as never).updateReportingHolds(row.id, patch as never, { honourProtection: { source: TOOL } });
    if (dropped.length > 0) throw new Error(`price band of ${row.slug} is held by an admin (${dropped.join(', ')}); nothing written`);
    const now = rowsOf<{ priceRangeMin: number | null; priceRangeMax: number | null }>(
      await tx.execute(sql`SELECT price_range_min AS "priceRangeMin", price_range_max AS "priceRangeMax" FROM ipos WHERE id = ${row.id}`)
    )[0];
    const changes: RepairLedgerFieldChange[] = [];
    for (const w of writes) {
      const before = int(cur[w.field]);
      if (int(now?.[w.field]) !== w.reference) throw new Error(`${w.field} of ${row.slug} was not stored; nothing written`);
      const replacedSource = w.field === 'priceRangeMin' ? cur.minSource : cur.maxSource;
      const upserted = await upsertFieldSource(tx, {
        ipoId: row.id,
        fieldName: w.field,
        source: 'CHITTORGARH',
        confidence: DETAIL_CONFIDENCE,
        previousValue: before === null ? null : String(before),
        dataLineage: { tool: TOOL, od: 'OD-184', method: 'CHITTORGARH_DETAIL_PAGE', pageId, readAt, replacedSource, pageStates: page, ...(w.restoresCollapsedBand ? { rule: 'OD-197' } : {}) },
        updatedBy: TOOL,
      });
      if (upserted.changes.length === 0) throw new Error(`provenance row of ${row.slug} ${w.field} was not updated; nothing written`);
      changes.push({ table: 'ipos', rowKey: row.id, field: COLUMN[w.field], before, after: w.reference }, ...upserted.changes);
    }
    return changes;
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<number> {
  const APPLY = process.argv.includes('--apply');
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${TOOL} (OD-184) ${APPLY ? 'APPLY' : 'DRY-RUN'}`);
  if (APPLY && !expectDb) {
    console.error(`${TOOL}: --apply needs --expect-db <name>; refusing.`);
    return 1;
  }
  const ipoScope = resolveIpoScope(process.argv, '--ipo');
  if (ipoScope.invalid.length > 0 || ipoScope.unusable) {
    console.error(`${TOOL}: --ipo needs valid uuids (${ipoScope.invalid.join(', ') || 'none parsed'}); refusing rather than run on all IPOs.`);
    return 2;
  }
  const reportFile = collectFlagValues(process.argv, '--report-file')[0];
  const pagesDir = collectFlagValues(process.argv, '--pages-dir')[0];
  if (reportFile && !pagesDir) {
    console.error(`${TOOL}: --report-file needs --pages-dir, so that a saved list is never mixed with live pages; refusing.`);
    return 2;
  }
  const { dbName } = await openRepairDb(db, { apply: APPLY, allowProd: process.argv.includes('--allow-prod'), toolName: TOOL, expectDb });
  await assertNoSchemaDrift(db, { apply: APPLY, toolName: TOOL });

  const readAt = new Date().toISOString();
  const { prices, reportRows, records } = await loadListPrices(reportFile);
  const skipSlugs = await unsafeSetForTool(db as never, records, TOOL);
  if (prices.size === 0) throw new Error('report 82 gave no usable row; refusing to judge any IPO against an empty list');
  // Page ids are counted over EVERY stored row, so a duplicate outside --ipo or outside the class still blocks.
  const pageIdCount = new Map<string, number>();
  for (const r of rowsOf<{ verifierUrl: string | null }>(await db.execute(sql`SELECT verifier_url AS "verifierUrl" FROM ipos WHERE verifier_url IS NOT NULL`))) {
    const id = chittorgarhPageIdOf(r.verifierUrl);
    if (id) pageIdCount.set(id, (pageIdCount.get(id) ?? 0) + 1);
  }
  const rows = await loadRows(ipoScope.ipoIds);
  console.log(`scope = ${describeIpoScope(ipoScope.ipoIds)}`);
  console.log(`db=${dbName} rows in class scope (IPO, CLOSED or LISTED, not hidden)=${rows.length} report rows=${reportRows} list pages=${prices.size}`);

  const guard = APPLY ? guardCacheInvalidation({ dbName, toolName: TOOL, keys: ['ipo:detail:*', 'ipo:list:*', 'ipo:search:*'] }) : { blocked: true };
  const redis = guard.blocked ? createNoopRedisClient() : getRedisClient();

  const readPage = async (row: DbRow, pageId: string): Promise<PageAnswer> => {
    try {
      const html = pagesDir
        ? fs.readFileSync(path.join(pagesDir, `${pageId}.html`), 'utf8')
        : await fetchChittorgarhDetailHtml(String(row.verifierUrl));
      return extractPriceBandFromDetailHtml(html);
    } catch (e) {
      logger.warn({ slug: row.slug, ipoId: row.id, pageId, source: 'CHITTORGARH', error: e instanceof Error ? e.message : String(e) }, `${TOOL}: detail page read failed`);
      return 'FETCH_FAILED';
    }
  };

  const counts: Record<string, number> = {};
  const changes: RepairLedgerFieldChange[] = [];
  let pagesRead = 0;
  let written = 0;
  let skipped = 0;
  let failed = 0;
  for (const row of rows) {
    if (skipSlugs.has(row.slug)) {
      counts.SKIPPED_UNSAFE_LINK = (counts.SKIPPED_UNSAFE_LINK ?? 0) + 1;
      console.log(`SKIPPED_UNSAFE_LINK     ${row.slug} [${row.status}]: its stored page link failed the link check (E1675)`);
      continue;
    }
    const pageId = chittorgarhPageIdOf(row.verifierUrl);
    const listPrice = pageId ? prices.get(pageId) ?? null : null;
    const duplicate = !!pageId && (pageIdCount.get(pageId) ?? 0) > 1;
    let page: PageAnswer;
    if (pageId && !duplicate && isPriceBandCandidate(inputOf(row, listPrice, duplicate, undefined))) {
      if (pagesRead > 0 && !pagesDir) await sleep(PAGE_READ_GAP_MS);
      page = await readPage(row, pageId);
      pagesRead++;
    }
    const decisions = decidePriceBandCatchUp(inputOf(row, listPrice, duplicate, page));
    for (const d of decisions) {
      counts[d.verdict] = (counts[d.verdict] ?? 0) + 1;
      if (d.verdict === 'NOT_A_CANDIDATE' || d.verdict === 'NO_PAGE_ID') continue;
      const source = d.field === 'priceRangeMin' ? row.minSource : row.maxSource;
      console.log(`${d.verdict.padEnd(23)} ${row.slug} [${row.status}] ${d.field} stored ${int(row[d.field]) ?? 'none'} (${source ?? 'no source'}) page ${d.reference ?? 'none'} list ${listPrice ?? 'none'}: ${d.reason}`);
    }
    const writes = decisions.filter(isWrite);
    if (writes.length === 0 || !pageId || !page || page === 'FETCH_FAILED') continue;
    if (!APPLY) {
      for (const w of writes) changes.push({ table: 'ipos', rowKey: row.id, field: COLUMN[w.field], before: int(row[w.field]), after: w.reference });
      continue;
    }
    try {
      const done = await applyRow(row, decisions, listPrice, page, pageId, redis, readAt);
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
    pagesRead,
  });
  console.log(`verdicts (per band end): ${JSON.stringify(counts)}`);
  console.log(`ledger ${ledger}; detail pages read ${pagesRead}; IPOs written ${written}; changed since read ${skipped}; failed ${failed}${APPLY ? '' : ' (dry run, nothing written)'}`);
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
