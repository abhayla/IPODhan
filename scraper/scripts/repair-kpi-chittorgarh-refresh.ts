/**
 * OD-240 repair (row E-fin-kpi-stale), the follow-up of the merged root fix #1870 (Fix kind: REPAIR).
 *
 * Class (by rule, never a slug list): offering_type = 'IPO', not hidden, status CLOSED or LISTED, a Chittorgarh page
 * link that passed the unsafe-link check and is not shared by two rows, and a stored financial_data roe, ronw,
 * debt_to_equity, pre_ipo_eps or post_ipo_eps whose provenance is CHITTORGARH. The page is read with the walk's own
 * parser (`readChittorgarhFinancialData`). A value the page contradicts is offered to the SAME consolidator call the
 * field-plan walk makes (`consolidatedUpsertChildRows`, source CHITTORGARH); the matrix entry (`sameSourceRefresh`)
 * decides, so a document or admin value is never replaced. Selection lives in `src/services/kpi-chittorgarh-refresh.ts`.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/repair-kpi-chittorgarh-refresh.ts
 *   npx tsx scripts/repair-kpi-chittorgarh-refresh.ts --apply --expect-db ipodhan_staging
 * Options: --ipo <uuid[,uuid]>; --report-file <json> (saved report 82 rows for the unsafe-link check).
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, IPORepository, configureUtcTimestampParsing } from '@ipodhan/shared';
import { sql } from 'drizzle-orm';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import logger from '../src/utils/logger.js';
import { FEATURE_FLAGS } from '../src/config/feature-flags.js';
import { fetchChittorgarhDetailHtml } from '../src/scrapers/chittorgarh-detail-sector.js';
import { readChittorgarhFinancialData } from '../src/scrapers/chittorgarh-detail-financials.js';
import { buildConsolidationDeps, createConsolidationOrchestrator } from '../src/services/consolidation-factory.js';
import { KPI_REFRESH_FIELDS, decideKpiRefresh, type KpiRefreshField, type KpiStoredValue } from '../src/services/kpi-chittorgarh-refresh.js';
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
  writeLedgerFile,
  type RepairLedgerFieldChange,
} from './lib/repair-tool.js';
import { readReport82ForLinkCheck, unsafeSetForTool } from './lib/unsafe-link-for-tools.js';
import { chittorgarhPageIdOf } from './lib/issue-size-report82-catch-up.js';
import { report82Years } from './repair-issue-size-from-report82.js';

configureUtcTimestampParsing();

const TOOL = 'repair-kpi-chittorgarh-refresh';
const PAGE_READ_GAP_MS = 1500;
const COLUMN: Record<KpiRefreshField, string> = { roe: 'roe', ronw: 'ronw', debtToEquity: 'debt_to_equity', preIpoEps: 'pre_ipo_eps', postIpoEps: 'post_ipo_eps' };
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface DbRow {
  id: string;
  slug: string;
  status: string;
  verifierUrl: string | null;
  [k: string]: unknown;
}

/** One row per IPO in the class: the stored KPI values and, per value, the source that owns it (provenance row_key ''). */
const selectRows = (scope: ReturnType<typeof sql>) => sql`
  SELECT i.id, i.slug, i.status::text AS status, i.verifier_url AS "verifierUrl",
    ${sql.raw(KPI_REFRESH_FIELDS.map((f) => `fd.${COLUMN[f]} AS "v_${f}", (SELECT s.source::text FROM field_sources s WHERE s.ipo_id = i.id AND s.table_name = 'financial_data' AND s.field_name IN ('${f}', '${COLUMN[f]}') AND s.row_key = '' ORDER BY (s.field_name = '${f}') DESC LIMIT 1) AS "s_${f}"`).join(', '))}
    FROM ipos i JOIN financial_data fd ON fd.ipo_id = i.id
   WHERE i.offering_type = 'IPO' AND i.hidden_at IS NULL AND i.status IN ('CLOSED', 'LISTED')
     AND i.verifier_url LIKE '%chittorgarh.com/ipo/%' AND ${scope}
   ORDER BY i.slug`;

const storedOf = (r: DbRow): Record<KpiRefreshField, KpiStoredValue> =>
  Object.fromEntries(KPI_REFRESH_FIELDS.map((f) => [f, { stored: num(r[`v_${f}`]), source: (r[`s_${f}`] as string | null) ?? null }])) as Record<KpiRefreshField, KpiStoredValue>;

async function main(): Promise<number> {
  const APPLY = process.argv.includes('--apply');
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${TOOL} (OD-240) ${APPLY ? 'APPLY' : 'DRY-RUN'}`);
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

  console.log(`flags: DEPLOY_SLOT=${process.env.DEPLOY_SLOT ?? 'unset'} ENABLE_CHILD_TABLE_CONSOLIDATION=${FEATURE_FLAGS.ENABLE_CHILD_TABLE_CONSOLIDATION} ENABLE_POLICY_WRITER=${FEATURE_FLAGS.ENABLE_POLICY_WRITER}`);
  if (APPLY && !FEATURE_FLAGS.ENABLE_CHILD_TABLE_CONSOLIDATION) {
    console.error(`${TOOL}: ENABLE_CHILD_TABLE_CONSOLIDATION is off here, so the consolidator would skip every write; refusing to apply.`);
    return 1;
  }
  const readAt = new Date().toISOString();
  const records = await readReport82ForLinkCheck(report82Years(), collectFlagValues(process.argv, '--report-file')[0]);
  const skipSlugs = await unsafeSetForTool(db as never, records, TOOL);
  const pageIdCount = new Map<string, number>();
  for (const r of rowsOf<{ verifierUrl: string | null }>(await db.execute(sql`SELECT verifier_url AS "verifierUrl" FROM ipos WHERE verifier_url IS NOT NULL`))) {
    const id = chittorgarhPageIdOf(r.verifierUrl);
    if (id) pageIdCount.set(id, (pageIdCount.get(id) ?? 0) + 1);
  }
  const rows = rowsOf<DbRow>(await db.execute(selectRows(buildIpoScopeCondition(ipoScope.ipoIds, 'i.id') ?? sql`TRUE`)));
  const owned = rows.filter((r) => KPI_REFRESH_FIELDS.some((f) => r[`s_${f}`] === 'CHITTORGARH'));
  console.log(`scope = ${describeIpoScope(ipoScope.ipoIds)}`);
  console.log(`db=${dbName} IPOs with financial_data in class=${rows.length}; with a CHITTORGARH-owned KPI value=${owned.length}`);

  const guard = APPLY ? guardCacheInvalidation({ dbName, toolName: TOOL, keys: ['ipo:detail:*', 'ipo:list:*', 'ipo:search:*'] }) : { blocked: true };
  const redis = guard.blocked ? createNoopRedisClient() : getRedisClient();
  const orchestrator = createConsolidationOrchestrator(new IPORepository(db as never, redis as never), buildConsolidationDeps(db, redis), redis as never);

  const counts: Record<string, number> = {};
  const changes: RepairLedgerFieldChange[] = [];
  let pagesRead = 0;
  let written = 0;
  let failed = 0;
  for (const row of owned) {
    const pageId = chittorgarhPageIdOf(row.verifierUrl);
    const skip = skipSlugs.has(row.slug) ? 'SKIPPED_UNSAFE_LINK' : !pageId ? 'NO_PAGE_ID' : (pageIdCount.get(pageId) ?? 0) > 1 ? 'SKIPPED_DUPLICATE_PAGE_ID' : null;
    if (skip) {
      counts[skip] = (counts[skip] ?? 0) + 1;
      console.log(`${skip.padEnd(26)} ${row.slug} [${row.status}]`);
      continue;
    }
    let reads;
    try {
      if (pagesRead > 0) await sleep(PAGE_READ_GAP_MS);
      pagesRead++;
      reads = readChittorgarhFinancialData(await fetchChittorgarhDetailHtml(String(row.verifierUrl)));
    } catch (e) {
      counts.FETCH_FAILED = (counts.FETCH_FAILED ?? 0) + 1;
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.warn({ slug: row.slug, ipoId: row.id, pageId, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${TOOL}: detail page read failed`);
      continue;
    }
    const decisions = decideKpiRefresh(storedOf(row), reads);
    for (const d of decisions) counts[d.verdict] = (counts[d.verdict] ?? 0) + 1;
    const offered = decisions.filter((d) => d.verdict === 'REFRESH');
    for (const d of offered) console.log(`REFRESH ${row.slug} [${row.status}] ${d.field} stored ${d.stored} (${d.source}) page ${d.page}`);
    if (offered.length === 0) continue;
    if (!APPLY) {
      for (const d of offered) changes.push({ table: 'financial_data', rowKey: row.id, field: COLUMN[d.field], before: d.stored, after: d.page });
      continue;
    }
    try {
      const data = Object.fromEntries(offered.map((d) => [d.field, d.page]));
      const r = await orchestrator.consolidatedUpsertChildRows(row.id, 'financial_data', [{ rowKey: '', data }], 'CHITTORGARH' as never, undefined, undefined, { writeRow: true });
      const out = r.rows[0];
      if (!out || out.skipped || !out.rowWrite?.written) throw new Error(`not written: ${out?.skipReason ?? (out?.rowWrite && 'reason' in out.rowWrite ? out.rowWrite.reason : undefined) ?? 'no row returned'}`);
      for (const d of offered) {
        const final = num(out.consolidatedData?.[d.field]);
        if (final === d.page) changes.push({ table: 'financial_data', rowKey: row.id, field: COLUMN[d.field], before: d.stored, after: d.page });
        else { counts.CONSOLIDATOR_KEPT_STORED = (counts.CONSOLIDATOR_KEPT_STORED ?? 0) + 1; console.log(`CONSOLIDATOR_KEPT_STORED ${row.slug} ${d.field} stored ${d.stored} page ${d.page} result ${final}`); }
      }
      written++;
    } catch (e) {
      failed++;
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error({ slug: row.slug, ipoId: row.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${TOOL} write failed`);
    }
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const ledger = writeLedgerFile(path.join(here, 'state', `${TOOL}-${dbName}-${APPLY ? 'apply' : 'dryrun'}-${Date.now()}.json`), {
    tool: TOOL, mode: APPLY ? 'apply' : 'dry-run', generatedAt: readAt, changes, dbName, counts, pagesRead,
  });
  console.log(`verdicts (per KPI value): ${JSON.stringify(counts)}`);
  console.log(`ledger ${ledger}; detail pages read ${pagesRead}; IPOs written ${written}; values changed ${APPLY ? changes.length : 0}; values to change ${APPLY ? 0 : changes.length}; failed ${failed}${APPLY ? '' : ' (dry run, nothing written)'}`);
  const unreadable = (counts.FETCH_FAILED ?? 0) > 0 || (pagesRead > 0 && !changes.length && !Object.keys(counts).some((k) => ['SAME', 'REFRESH', 'KEEP_OTHER_OWNER', 'NO_STORED_VALUE'].includes(k)));
  if (unreadable) console.error(`${TOOL}: ${counts.FETCH_FAILED ?? 0} page read(s) failed or no page printed a KPI table; the run is not a measurement.`);
  return failed > 0 || unreadable ? 2 : 0;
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
