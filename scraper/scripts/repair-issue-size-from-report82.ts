/**
 * OD-181: one catch-up of `ipos.issue_size` for CLOSED and LISTED IPOs from Chittorgarh's IPO list
 * (report 82), the same list the live cycle reads for UPCOMING and OPEN IPOs.
 *
 * Class (by rule, never a slug list): offering_type = 'IPO', not hidden, status CLOSED or LISTED,
 * the row carries a Chittorgarh page id, and the stored issue size differs from the total report 82
 * states for that page id. Who owns the stored value decides the outcome
 * (`lib/issue-size-report82-catch-up.ts`): a CHITTORGARH value and a T-452 repair value held
 * at ADMIN rank are replaced; an exchange value, a document value, a real admin value and a value
 * with no provenance row are kept and counted (only Chittorgarh's own figures are ever corrected). A row this tool wrote is never written again.
 *
 * The write goes through `IPORepository.applyIssueSizeRepair` (admin hold honoured) and stamps
 * CHITTORGARH provenance with the previous value and source. Never written at ADMIN rank.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/repair-issue-size-from-report82.ts
 *   npx tsx scripts/repair-issue-size-from-report82.ts --apply --expect-db ipodhan_staging
 * Options: --ipo <uuid[,uuid]> limits the rows; --report-file <json> reads saved report rows, no network.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, IPORepository, configureUtcTimestampParsing } from '@ipodhan/shared';
import * as schema from '@ipodhan/shared/db/schema';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import { HeldByAdminError, assertNotHeld } from '@ipodhan/shared/services/field-hold';
import { sql } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import logger from '../src/utils/logger.js';
import { REPORT82_CONFIDENCE } from '../src/services/chittorgarh-issue-type-fill.js';
import {
  assertNoSchemaDrift,
  buildIpoScopeCondition,
  createNoopRedisClient,
  diffToLedgerEntries,
  guardCacheInvalidation,
  openRepairDb,
  readExpectDbFlag,
  collectFlagValues,
  describeIpoScope,
  resolveIpoScope,
  upsertFieldSource,
  writeLedgerFile,
  type RepairLedgerFieldChange,
} from './lib/repair-tool.js';
import { unsafeSetForTool } from './lib/unsafe-link-for-tools.js';
import { fetchReport82CurrentYear } from './lib/chittorgarh-report82-discovery.js';
import {
  CATCH_UP_TOOL,
  REPORT82_TOTAL_COL,
  T452_REPAIR_NOTE_PREFIX,
  chittorgarhPageIdOf,
  collectIssueTotalsByPageId,
  decideIssueSizeCatchUp,
  type ReferenceTotal,
} from './lib/issue-size-report82-catch-up.js';

configureUtcTimestampParsing();

const CATEGORIES = ['mainboard', 'sme'] as const;
/** Report 82 is keyed by calendar year; three years cover every IPO the 400-day comparison reads. */
const YEARS_BACK = 2;
const rowsOf = <T>(res: unknown): T[] => (res as { rows?: T[] }).rows ?? (res as T[]);
const crore = (rupees: number | null) => (rupees === null ? 'none' : (rupees / 1e7).toFixed(2));

interface DbRow {
  id: string;
  slug: string;
  status: string;
  issueSize: string | null;
  verifierUrl: string | null;
  source: string | null;
  lineage: unknown;
  protected: boolean;
  /** Lock facts, read only through the shared predicate. */
  [lockFact: string]: unknown;
}

export function report82Years(now: Date = new Date()): number[] {
  const istYear = new Date(now.getTime() + 330 * 60_000).getUTCFullYear();
  return Array.from({ length: YEARS_BACK + 1 }, (_, i) => istYear - i);
}

async function loadTotals(reportFile: string | undefined): Promise<{ totals: Map<string, ReferenceTotal>; reportRows: number; records: Array<Record<string, unknown>> }> {
  if (reportFile) {
    // A saved copy of the report rows (a JSON array): a repeatable run with no network.
    const saved = JSON.parse(fs.readFileSync(reportFile, 'utf8')) as Array<Record<string, unknown>>;
    return { totals: collectIssueTotalsByPageId(saved), reportRows: saved.length, records: saved };
  }
  const all: Array<Record<string, unknown>> = [];
  for (const year of report82Years()) {
    for (const category of CATEGORIES) {
      const part = (await fetchReport82CurrentYear(category, year)) as Array<Record<string, unknown>>;
      if (part.length === 0) throw new Error(`report 82 ${year} ${category} returned no rows; refusing a partial list`);
      all.push(...part);
    }
  }
  return { totals: collectIssueTotalsByPageId(all), reportRows: all.length, records: all };
}

async function loadRows(ipoIds: readonly string[]): Promise<DbRow[]> {
  const scope = buildIpoScopeCondition(ipoIds, 'i.id') ?? sql`TRUE`;
  return rowsOf<DbRow>(
    await db.execute(sql`
      SELECT i.id, i.slug, i.status::text AS status, i.issue_size::text AS "issueSize", i.verifier_url AS "verifierUrl",
             fs.source::text AS source, fs.data_lineage AS lineage,
             ${scraperWriteBlockSqlColumns()},
             EXISTS (SELECT 1 FROM field_protection_metadata p
                      WHERE p.ipo_id = i.id AND p.table_name = 'ipos' AND p.field_name = 'issueSize' AND p.is_protected) AS protected
        FROM ipos i
        LEFT JOIN field_sources fs
          ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'issueSize' AND fs.row_key = ''
       WHERE i.offering_type = 'IPO' AND i.hidden_at IS NULL AND i.status IN ('CLOSED', 'LISTED') AND ${scope}
       ORDER BY i.slug`)
  );
}

/** One row, one transaction: re-read under lock, write through the repository, stamp provenance. */
export async function applyRow(row: DbRow, reference: number, pageId: string, redis: unknown, readAt: string): Promise<RepairLedgerFieldChange[] | null> {
  return db.transaction(async (tx) => {
    const cur = rowsOf<{ issueSize: string | null; updatedAt: string }>(
      await tx.execute(sql`SELECT issue_size::text AS "issueSize", updated_at::text AS "updatedAt" FROM ipos WHERE id = ${row.id} FOR UPDATE`)
    )[0];
    if (!cur || cur.issueSize !== row.issueSize) return null;
    // The verdict was reached on an unlocked read: decide again on the provenance row as it stands now.
    const fsNow = rowsOf<{ source: string | null; lineage: unknown }>(
      await tx.execute(sql`SELECT source::text AS source, data_lineage AS lineage FROM field_sources
        WHERE ipo_id = ${row.id} AND table_name = 'ipos' AND field_name = 'issueSize' AND row_key = '' FOR UPDATE`)
    )[0];
    const again = decideIssueSizeCatchUp({ stored: Number(cur.issueSize), source: fsNow?.source ?? null, lineage: fsNow?.lineage, hasPageId: true, reference });
    if (again.verdict !== 'WRITE' || (fsNow?.source ?? null) !== row.source) return null;
    assertNotHeld(await new IPORepository(tx as never, redis as never).applyIssueSizeRepair(row.id, String(reference)), row.id);
    const now = rowsOf<{ issueSize: string | null; updatedAt: string }>(
      await tx.execute(sql`SELECT issue_size::text AS "issueSize", updated_at::text AS "updatedAt" FROM ipos WHERE id = ${row.id}`)
    )[0];
    const lineage = { tool: CATCH_UP_TOOL, od: 'OD-181', method: 'CHITTORGARH_REPORT_82', field: REPORT82_TOTAL_COL, pageId, readAt, replacedSource: row.source };
    const upserted = await upsertFieldSource(tx, {
      ipoId: row.id,
      fieldName: 'issueSize',
      source: 'CHITTORGARH',
      confidence: REPORT82_CONFIDENCE,
      previousValue: row.issueSize,
      dataLineage: lineage,
      updatedBy: CATCH_UP_TOOL,
    });
    // upsertFieldSource never relabels an ADMIN provenance row (OD-131). A T-452 repair value is a tool's
    // Chittorgarh figure filed at ADMIN rank, so OD-181 relabels exactly that row; no match aborts the write.
    if (row.source === 'ADMIN' && upserted.changes.length === 0) {
      const relabelled = await tx
        .update(schema.fieldSources)
        .set({ source: 'CHITTORGARH', confidence: REPORT82_CONFIDENCE, previousValue: row.issueSize, previousSource: 'ADMIN', dataLineage: lineage, updatedAt: new Date(), updatedBy: CATCH_UP_TOOL })
        .where(sql`${schema.fieldSources.ipoId} = ${row.id} AND ${schema.fieldSources.tableName} = 'ipos' AND ${schema.fieldSources.fieldName} = 'issueSize'
          AND ${schema.fieldSources.rowKey} = '' AND ${schema.fieldSources.source} = 'ADMIN'
          AND ${schema.fieldSources.dataLineage}->>'note' LIKE ${T452_REPAIR_NOTE_PREFIX + '%'}
          AND NOT (${schema.fieldSources.dataLineage} ? 'method') AND NOT (${schema.fieldSources.dataLineage} ? 'adminKeys')`)
        .returning({ id: schema.fieldSources.id });
      if (relabelled.length !== 1) throw new Error(`provenance row of ${row.slug} is no longer a T-452 repair row; nothing written`);
      upserted.changes.push({ table: 'field_sources', rowKey: relabelled[0].id, field: 'source', before: 'ADMIN', after: 'CHITTORGARH' });
    }
    if (upserted.changes.length === 0) throw new Error(`provenance row of ${row.slug} was not updated; nothing written`);
    return [
      ...diffToLedgerEntries('ipos', row.id, { issue_size: cur.issueSize, updated_at: cur.updatedAt }, { issue_size: now?.issueSize ?? null, updated_at: now?.updatedAt ?? null }),
      ...upserted.changes,
    ];
  });
}

async function main(): Promise<number> {
  const APPLY = process.argv.includes('--apply');
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${CATCH_UP_TOOL} (OD-181) ${APPLY ? 'APPLY' : 'DRY-RUN'}`);
  if (APPLY && !expectDb) {
    console.error(`${CATCH_UP_TOOL}: --apply needs --expect-db <name>; refusing.`);
    return 1;
  }
  const ipoScope = resolveIpoScope(process.argv, '--ipo');
  if (ipoScope.invalid.length > 0 || ipoScope.unusable) {
    console.error(`${CATCH_UP_TOOL}: --ipo needs valid uuids (${ipoScope.invalid.join(', ') || 'none parsed'}); refusing rather than run on all IPOs.`);
    return 2;
  }
  const { dbName } = await openRepairDb(db, { apply: APPLY, allowProd: process.argv.includes('--allow-prod'), toolName: CATCH_UP_TOOL, expectDb });
  await assertNoSchemaDrift(db, { apply: APPLY, toolName: CATCH_UP_TOOL });

  const readAt = new Date().toISOString();
  const { totals, reportRows, records } = await loadTotals(collectFlagValues(process.argv, '--report-file')[0]);
  if (totals.size === 0) throw new Error('report 82 gave no usable total; refusing to judge any row against an empty list');
  const skipSlugs = await unsafeSetForTool(db as never, records, CATCH_UP_TOOL);
  const rows = await loadRows(ipoScope.ipoIds);
  const pageIdCount = new Map<string, number>();
  for (const r of rows) {
    const id = chittorgarhPageIdOf(r.verifierUrl);
    if (id) pageIdCount.set(id, (pageIdCount.get(id) ?? 0) + 1);
  }
  console.log(`scope = ${describeIpoScope(ipoScope.ipoIds)}`);
  console.log(`db=${dbName} rows in class scope (IPO, CLOSED or LISTED, not hidden)=${rows.length} report rows=${reportRows} page ids with a total=${totals.size}`);

  const guard = APPLY ? guardCacheInvalidation({ dbName, toolName: CATCH_UP_TOOL, keys: ['ipo:detail:*', 'ipo:list:*', 'ipo:search:*'] }) : { blocked: true };
  const redis = guard.blocked ? createNoopRedisClient() : getRedisClient();

  const counts: Record<string, number> = {};
  const changes: RepairLedgerFieldChange[] = [];
  let written = 0;
  let held = 0;
  let skipped = 0;
  let failed = 0;
  for (const row of rows) {
    const pageId = chittorgarhPageIdOf(row.verifierUrl);
    if (skipSlugs.has(row.slug)) {
      counts.SKIPPED_UNSAFE_LINK = (counts.SKIPPED_UNSAFE_LINK ?? 0) + 1;
      console.log(`SKIPPED_UNSAFE_LINK  ${row.slug} [${row.status}]: its stored page link failed the link check (E1675)`);
      continue;
    }
    const stored = row.issueSize === null ? null : Number(row.issueSize);
    const reference = pageId ? totals.get(pageId) : undefined;
    const d = decideIssueSizeCatchUp({ stored, source: row.source, lineage: row.lineage, hasPageId: !!pageId, reference, held: row.protected || scraperWriteBlockedRaw(row as never).blocked, duplicatePageId: !!pageId && (pageIdCount.get(pageId) ?? 0) > 1 });
    counts[d.verdict] = (counts[d.verdict] ?? 0) + 1;
    if (d.verdict === 'NOOP_SAME') continue;
    const refText = typeof reference === 'number' ? crore(reference) : String(reference ?? 'none');
    console.log(`${d.verdict.padEnd(19)} ${row.slug} [${row.status}] stored ${crore(stored)} cr (${row.source ?? 'no source'}) report ${refText} cr: ${d.reason}`);
    if (d.verdict !== 'WRITE' || typeof reference !== 'number' || !pageId) continue;
    if (!APPLY) {
      changes.push({ table: 'ipos', rowKey: row.id, field: 'issue_size', before: row.issueSize, after: String(reference) });
      continue;
    }
    try {
      const done = await applyRow(row, reference, pageId, redis, readAt);
      if (!done) {
        skipped++;
        logger.warn({ slug: row.slug, ipoId: row.id }, `${CATCH_UP_TOOL}: row or its provenance changed since it was read, skipped`);
        continue;
      }
      changes.push(...done);
      written++;
    } catch (e) {
      if (e instanceof HeldByAdminError) {
        held++;
        logger.warn({ slug: row.slug, ipoId: row.id, dropped: e.dropped }, `${CATCH_UP_TOOL}: held by admin, skipped`);
        continue;
      }
      failed++;
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error({ slug: row.slug, ipoId: row.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${CATCH_UP_TOOL} write failed`);
    }
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const ledger = writeLedgerFile(path.join(here, 'state', `${CATCH_UP_TOOL}-${dbName}-${APPLY ? 'apply' : 'dryrun'}-${Date.now()}.json`), {
    tool: CATCH_UP_TOOL,
    mode: APPLY ? 'apply' : 'dry-run',
    generatedAt: readAt,
    changes,
    dbName,
    counts,
  });
  console.log(`verdicts: ${JSON.stringify(counts)}`);
  console.log(`ledger ${ledger}; written ${written}; held by admin ${held}; changed since read ${skipped}; failed ${failed}${APPLY ? '' : ' (dry run, nothing written)'}`);
  return failed > 0 ? 2 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main()
    .then((code) => process.exit(code))
    .catch((e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error({ error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${CATCH_UP_TOOL} crashed`);
      process.exit(2);
    });
}
