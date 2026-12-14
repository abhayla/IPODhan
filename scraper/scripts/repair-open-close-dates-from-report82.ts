/**
 * OD-183: one catch-up of `ipos.open_date` and `ipos.close_date` for CLOSED and LISTED IPOs from the
 * dates Chittorgarh's IPO list (report 82) states for the row's own page id.
 *
 * Class (by rule, never a slug list): offering_type = 'IPO', not hidden, status CLOSED or LISTED, the
 * row carries a Chittorgarh page id, and a stored date differs from the list's. Who owns the stored
 * date decides (`src/services/timetable-dates-report82-catch-up.ts`; the pass itself is
 * `src/services/timetable-dates-pass.ts`, which the daily closed-row reconcile also runs, and which
 * also catches up the listing date, OD-188): Chittorgarh's own date is replaced; a
 * retired website's date (Moneycontrol) is replaced ONLY with `--replace-retired-website`, which is
 * passed only once the owner has allowed it; an exchange, document, admin or untracked date is kept.
 *
 * The write goes through `IPORepository.updateReportingHolds` (admin hold honoured) and stamps
 * CHITTORGARH provenance with the previous value and source. Status is never written.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/repair-open-close-dates-from-report82.ts
 *   npx tsx scripts/repair-open-close-dates-from-report82.ts --apply --expect-db ipodhan_staging
 * Options: --replace-retired-website; --replace-stale-or-unsourced (OD-198); --ipo <uuid[,uuid]>; --report-file <json> (saved rows, no network).
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, configureUtcTimestampParsing } from '@ipodhan/shared';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadUnsafeLinkSlugs } from '../src/services/unsafe-link-slugs-loader.js';
import logger from '../src/utils/logger.js';
import { REPORT82_CONFIDENCE } from '../src/services/chittorgarh-issue-type-fill.js';
import {
  assertNoSchemaDrift,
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
import { report82Years } from './repair-issue-size-from-report82.js';
import { DATES_CATCH_UP_TOOL as TOOL, type ReferenceWindow } from '../src/services/timetable-dates-report82-catch-up.js';
import {
  applyRowDates, decideRowDates, runTimetableDatesPass,
  type DatesPassChange, type DatesPassRow, type DatesProvenanceWriter,
} from '../src/services/timetable-dates-pass.js';

configureUtcTimestampParsing();

const CATEGORIES = ['mainboard', 'sme'] as const;

async function loadRecords(reportFile: string | undefined): Promise<Array<Record<string, unknown>>> {
  if (reportFile) return JSON.parse(fs.readFileSync(reportFile, 'utf8')) as Array<Record<string, unknown>>;
  const all: Array<Record<string, unknown>> = [];
  for (const year of report82Years()) {
    for (const category of CATEGORIES) {
      const rows = (await fetchReport82CurrentYear(category, year)) as Array<Record<string, unknown>>;
      if (rows.length === 0) throw new Error(`report 82 ${year} ${category} returned no rows; refusing a partial list`);
      all.push(...rows);
    }
  }
  return all;
}

/** The tool's provenance stamp: the shared repair upsert, which also reports the ledger's before/after. */
const writeProvenance: DatesProvenanceWriter = async (tx, p) => {
  const upserted = await upsertFieldSource(tx as never, {
    ipoId: p.ipoId,
    fieldName: p.fieldName,
    source: 'CHITTORGARH',
    confidence: REPORT82_CONFIDENCE,
    previousValue: p.previousValue,
    dataLineage: p.dataLineage,
    updatedBy: TOOL,
  });
  if (upserted.changes.length === 0) throw new Error(`provenance row of ${p.ipoId} ${p.fieldName} was not updated; nothing written`);
  return upserted.changes as DatesPassChange[];
};

const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

/** One row through the shared write (integration tests drive this directly). It does NOT check the link (E1674): only `runTimetableDatesPass` skips unsafe-link rows. */
export async function applyRow(
  row: DatesPassRow, reference: ReferenceWindow, pageId: string, redis: unknown, readAt: string, today: string, replaceRetiredWebsite: boolean, replaceStaleOrUnsourced = false
): Promise<RepairLedgerFieldChange[] | null> {
  const planned = decideRowDates(row, reference, false, today, replaceRetiredWebsite, undefined, replaceStaleOrUnsourced);
  return applyRowDates({ db: db as never, redis: redis as never, today, replaceRetiredWebsite, replaceStaleOrUnsourced, caller: TOOL, writeProvenance }, row, planned, reference, pageId, readAt) as Promise<RepairLedgerFieldChange[] | null>;
}

async function main(): Promise<number> {
  const APPLY = process.argv.includes('--apply');
  const replaceRetiredWebsite = process.argv.includes('--replace-retired-website');
  // OD-198 (owner, 2026-12-14): opt-in per run, so an ordinary OD-183 catch-up never widens silently.
  const replaceStaleOrUnsourced = process.argv.includes('--replace-stale-or-unsourced');
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${TOOL} (OD-183, OD-188) ${APPLY ? 'APPLY' : 'DRY-RUN'} retired-website dates: ${replaceRetiredWebsite ? 'REPLACED' : 'kept'}; stale or unsourced dates (OD-198): ${replaceStaleOrUnsourced ? 'REPLACED' : 'kept'}`);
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
  const today = todayIst();
  const records = await loadRecords(collectFlagValues(process.argv, '--report-file')[0]);
  const guard = APPLY ? guardCacheInvalidation({ dbName, toolName: TOOL, keys: ['ipo:detail:*', 'ipo:list:*', 'ipo:search:*'] }) : { blocked: true };
  const redis = guard.blocked ? createNoopRedisClient() : getRedisClient();
  console.log(`scope = ${describeIpoScope(ipoScope.ipoIds)}`);

  const result = await runTimetableDatesPass({
    db: db as never,
    redis: redis as never,
    records,
    apply: APPLY,
    today,
    replaceRetiredWebsite,
    replaceStaleOrUnsourced,
    caller: TOOL,
    writeProvenance,
    // E1674: from ALL stored rows, never from --ipo, so a page shared with a row outside the scope is still seen.
    skipSlugs: await loadUnsafeLinkSlugs(db as never, records),
    onlyIpoIds: new Set(ipoScope.ipoIds),
    onDecision: (row, d) => {
      if (d.verdict === 'NOOP_SAME' || d.verdict === 'NO_PAGE_ID') return;
      // The list prints no listing date for most closed rows; that is not a finding.
      if (d.field === 'listingDate' && d.verdict === 'NO_REFERENCE') return;
      const f = row.dates[d.field];
      console.log(`${d.verdict.padEnd(20)} ${row.slug} [${row.status}] ${d.field} stored ${f.stored ?? 'none'} (${f.source ?? 'no source'}) list ${d.reference ?? 'none'}: ${d.reason}`);
    },
    onError: (row, e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error({ slug: row.slug, ipoId: row.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${TOOL} write failed`);
    },
  });
  console.log(`db=${dbName} rows in class scope (IPO, CLOSED or LISTED, not hidden)=${result.rows} report rows=${records.length} list pages=${result.pages} today(IST)=${today}`);

  const here = path.dirname(fileURLToPath(import.meta.url));
  const ledger = writeLedgerFile(path.join(here, 'state', `${TOOL}-${dbName}-${APPLY ? 'apply' : 'dryrun'}-${Date.now()}.json`), {
    tool: TOOL,
    mode: APPLY ? 'apply' : 'dry-run',
    generatedAt: readAt,
    changes: result.changes as RepairLedgerFieldChange[],
    dbName,
    counts: result.counts,
    replaceRetiredWebsite,
    replaceStaleOrUnsourced,
  });
  console.log(`verdicts (per date field): ${JSON.stringify(result.counts)}`);
  console.log(`ledger ${ledger}; IPOs written ${result.written}; changed since read ${result.changedSinceRead}; failed ${result.failed}${APPLY ? '' : ' (dry run, nothing written)'}`);
  return result.failed > 0 ? 2 : 0;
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
