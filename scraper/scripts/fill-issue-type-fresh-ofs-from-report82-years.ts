/**
 * Catch-up for `ipo_details.issue_type`, `fresh_issue` and `ofs_issue` on IPOs of earlier years.
 *
 * The live cycle fills these three columns from Chittorgarh's IPO list (report 82), but it reads only
 * the current calendar year of the list (plus the previous one from January to March). An IPO that
 * opened in an earlier year and was still blank is never filled: measured on staging 2026-12-13,
 * 41 of 49 blank issue types and 41 of 52 blank fresh-issue values are November and December 2025 IPOs.
 *
 * This tool runs the SAME two fill jobs (`runIssueTypeFillJob`, `runFreshOfsFillJob`) over three
 * calendar years of the list. Nothing about the write changes: a blank column is filled, a stored
 * value is never overwritten, an admin-held or locked IPO is refused, a name match needs the same
 * open date, a split that does not reconcile is withheld. Class, by rule: every stored IPO whose
 * column is blank and whose list row is in those three years.
 *
 * `--repair-net-pairs` instead corrects the fresh/OFS pairs this fill stored NET of the reserved (market maker)
 * part, LISTED rows included: replaced by the full figure where the list proves it, blanked otherwise. It fills
 * nothing and leaves issue type alone.
 *
 * DRY-RUN by default (the dry run reads holds and locks itself, because the live probe files an
 * admin notification). `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/fill-issue-type-fresh-ofs-from-report82-years.ts
 *   npx tsx scripts/fill-issue-type-fresh-ofs-from-report82-years.ts --apply --expect-db ipodhan_staging
 * A stored row with no open date is never written (its identity against an older list row is unproven).
 * Option: --report-file <json> reads saved report rows, no network.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, FieldSourcesRepository, filterProtectedFields, configureUtcTimestampParsing } from '@ipodhan/shared';
import { sql } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import logger from '../src/utils/logger.js';
import { makeIpoDetailsWriter } from '../src/services/filing-persist-deps.js';
import { makeIssueTypeJobDeps, runIssueTypeFillJob } from '../src/services/chittorgarh-issue-type-job.js';
import { makeFreshOfsJobDeps, runFreshOfsFillJob } from '../src/services/chittorgarh-fresh-ofs-fill.js';
import {
  assertNoSchemaDrift,
  collectFlagValues,
  createNoopRedisClient,
  guardCacheInvalidation,
  openRepairDb,
  readExpectDbFlag,
  writeLedgerFile,
  type RepairLedgerFieldChange,
} from './lib/repair-tool.js';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from '@ipodhan/shared/services/scraper-write-block';
import { openDateFromRecord } from '../src/scrapers/chittorgarh-report82-fields.js';
import { fetchReport82CurrentYear } from './lib/chittorgarh-report82-discovery.js';
import { report82Years } from './repair-issue-size-from-report82.js';

configureUtcTimestampParsing();

export const YEARS_FILL_TOOL = 'fill-issue-type-fresh-ofs-from-report82-years';
const CATEGORIES = ['mainboard', 'sme'] as const;

export async function loadReport(reportFile: string | undefined): Promise<Array<Record<string, unknown>>> {
  let all: Array<Record<string, unknown>> = [];
  if (reportFile) {
    all = JSON.parse(fs.readFileSync(reportFile, 'utf8')) as Array<Record<string, unknown>>;
  } else {
    for (const year of report82Years()) {
      for (const category of CATEGORIES) {
        const rows = (await fetchReport82CurrentYear(category, year)) as Array<Record<string, unknown>>;
        console.log(`list ${year} ${category}: ${rows.length} rows`);
        // Each year lists dozens of issues per segment: an empty read is a broken call, never a quiet year.
        if (rows.length === 0) throw new Error(`report 82 ${year} ${category} returned no rows; refusing a partial list`);
        all.push(...rows);
      }
    }
  }
  // An earlier year is only safe to match with BOTH open dates known: with one missing, the fill jobs
  // skip their date check, and a stored row could take the values of the same company's older issue.
  const dated = all.filter((r) => openDateFromRecord(r) !== null);
  if (dated.length !== all.length) console.log(`dropped ${all.length - dated.length} list rows with no open date`);
  return dated;
}

/** Stored rows the tool must not write: no open date (identity unproven), and, for the dry run, held or locked. */
async function loadRefusals(): Promise<{ noOpenDate: Set<string>; held: Set<string> }> {
  const res = (await db.execute(sql`
    SELECT i.id::text AS id, (i.open_date IS NULL) AS "noOpenDate", ${scraperWriteBlockSqlColumns()},
           EXISTS (SELECT 1 FROM field_protection_metadata p WHERE p.ipo_id = i.id AND p.table_name = 'ipo_details'
                    AND p.field_name IN ('issueType', 'freshIssue', 'ofsIssue') AND p.is_protected) AS protected
      FROM ipos i`)) as unknown as { rows: Array<Record<string, unknown>> };
  return {
    noOpenDate: new Set(res.rows.filter((r) => r.noOpenDate).map((r) => String(r.id))),
    held: new Set(res.rows.filter((r) => r.protected || scraperWriteBlockedRaw(r as never).blocked).map((r) => String(r.id))),
  };
}

async function main(): Promise<number> {
  const APPLY = process.argv.includes('--apply');
  const REPAIR_NET = process.argv.includes('--repair-net-pairs');
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${YEARS_FILL_TOOL} ${APPLY ? 'APPLY' : 'DRY-RUN'}${REPAIR_NET ? ' repair-net-pairs' : ''}`);
  if (APPLY && !expectDb) {
    console.error(`${YEARS_FILL_TOOL}: --apply needs --expect-db <name>; refusing.`);
    return 1;
  }
  const { dbName } = await openRepairDb(db, { apply: APPLY, allowProd: process.argv.includes('--allow-prod'), toolName: YEARS_FILL_TOOL, expectDb });
  await assertNoSchemaDrift(db, { apply: APPLY, toolName: YEARS_FILL_TOOL });

  const readAt = new Date().toISOString();
  const records = await loadReport(collectFlagValues(process.argv, '--report-file')[0]);
  console.log(`db=${dbName} report rows over ${report82Years().join(', ')}=${records.length}`);

  const guard = APPLY ? guardCacheInvalidation({ dbName, toolName: YEARS_FILL_TOOL, keys: ['ipo:detail:*'] }) : { blocked: true };
  const redis = (guard.blocked ? createNoopRedisClient() : getRedisClient()) as never;
  const protect = (id: string, table: string, data: Record<string, unknown>, scraperName: string) =>
    filterProtectedFields(id, table, data, scraperName, db, redis);
  const writer = makeIpoDetailsWriter();
  const changes: RepairLedgerFieldChange[] = [];
  const note = (ipoId: string, field: string, after: string, before: string | null = null) => {
    changes.push({ table: 'ipo_details', rowKey: ipoId, field, before, after });
    const verb = before === null ? (APPLY ? 'FILLED' : 'WOULD_FILL') : APPLY ? 'REPAIRED' : 'WOULD_REPAIR';
    console.log(`${verb} ${ipoId} ${field} = ${after}${before === null ? '' : ` (was ${before})`}`);
  };

  const refuse = await loadRefusals();
  console.log(`stored rows with no open date (never written by this tool)=${refuse.noOpenDate.size}`);
  const base = makeIssueTypeJobDeps(db as never, writer, new FieldSourcesRepository(db, redis) as never, protect, logger as never);
  base.fetchReport = async () => records;
  const liveFillIssueType = base.fillIssueTypeIfNull;
  base.fillIssueTypeIfNull = async (ipoId, issueType) => {
    if (refuse.noOpenDate.has(ipoId)) return false;
    // The dry run cannot ask the guarded writer whether the column is blank, so it reads it.
    const wrote = APPLY ? await liveFillIssueType(ipoId, issueType) : await isBlank(ipoId, ['issue_type']);
    if (wrote) note(ipoId, 'issue_type', issueType);
    return wrote;
  };
  const split = makeFreshOfsJobDeps(base, writer, { upsertConflict: async () => undefined }, protect);
  // Test seam beside --report-file: saved issue pages (url -> html), so the page proof runs without a network.
  const pageFile = collectFlagValues(process.argv, '--page-file')[0];
  if (pageFile) {
    if (process.argv.includes('--allow-prod')) throw new Error('--page-file is a test seam: refused with --allow-prod');
    const pages = JSON.parse(fs.readFileSync(pageFile, 'utf8')) as Record<string, string>;
    split.readIssuePage = async (url) => {
      if (!(url in pages)) throw new Error(`no saved page for ${url}`);
      return pages[url];
    };
  }
  if (REPAIR_NET) {
    const liveRefresh = split.refreshFreshOfsFromOwnReport;
    const liveBlank = split.blankOwnPair;
    split.refreshFreshOfsFromOwnReport = async (ipoId, old, next, opts) => {
      if (refuse.noOpenDate.has(ipoId) || refuse.held.has(ipoId)) return { wrote: false, reason: 'held' };
      const res = APPLY ? await liveRefresh(ipoId, old, next, opts) : { wrote: true as const, old };
      if (res.wrote) note(ipoId, 'fresh_issue+ofs_issue', `${next.freshIssue}+${next.ofsIssue}`, `${old.fresh}+${old.ofs}`);
      return res;
    };
    split.blankOwnPair = async (pair) => {
      if (refuse.noOpenDate.has(pair.ipoId) || refuse.held.has(pair.ipoId)) return 'HELD';
      const out = APPLY ? await liveBlank(pair) : 'BLANKED';
      if (out === 'BLANKED') note(pair.ipoId, 'fresh_issue+ofs_issue', 'blank', `${pair.fresh}+${pair.ofs}`);
      return out;
    };
    if (!APPLY) split.trackFieldUpdate = async () => undefined;
  } else {
    // This tool only fills blanks (OD-180 refresh is the live job's work): never refresh or record from here.
    split.refreshFreshOfsFromOwnReport = async () => ({ wrote: false, reason: 'tool' });
    split.blankOwnPair = async () => 'HELD';
  }
  const liveFillSplit = split.fillFreshOfsIfNull;
  split.fillFreshOfsIfNull = async (ipoId, values) => {
    if (refuse.noOpenDate.has(ipoId)) return { fresh: false, ofs: false };
    const wrote = APPLY
      ? await liveFillSplit(ipoId, values)
      : { fresh: await isBlank(ipoId, ['fresh_issue']), ofs: await isBlank(ipoId, ['ofs_issue']) };
    if (wrote.fresh) note(ipoId, 'fresh_issue', values.freshIssue);
    if (wrote.ofs) note(ipoId, 'ofs_issue', values.ofsIssue);
    return wrote;
  };
  for (const d of [base, split] as Array<typeof base>) {
    const liveAllowed = d.isWriteAllowed.bind(d);
    // No probe for a row this tool refuses (a probe of a held IPO files an admin notification). A refused
    // no-open-date row is counted under blockedByAdmin by the jobs, beside held and locked rows.
    d.isWriteAllowed = async (ipoId: string, value: never) =>
      refuse.noOpenDate.has(ipoId) ? false : APPLY ? liveAllowed(ipoId, value) : !refuse.held.has(ipoId);
    if (!APPLY) {
      d.ensureDetailsRow = async () => false;
      d.trackFieldUpdate = async () => undefined;
    }
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  let issueType: Awaited<ReturnType<typeof runIssueTypeFillJob>> | undefined;
  let freshOfs: Awaited<ReturnType<typeof runFreshOfsFillJob>> | undefined;
  try {
    if (!REPAIR_NET) issueType = await runIssueTypeFillJob(base);
    freshOfs = await runFreshOfsFillJob(split, { repairNetPairs: REPAIR_NET });
  } finally {
    // Written even when a job throws: values already filled must be on record.
    if ((!issueType && !REPAIR_NET) || !freshOfs) writeLedgerFile(path.join(here, 'state', `${YEARS_FILL_TOOL}-${dbName}-partial-${Date.now()}.json`), { tool: YEARS_FILL_TOOL, mode: APPLY ? 'apply' : 'dry-run', generatedAt: readAt, changes, dbName });
  }
  const ledger = writeLedgerFile(path.join(here, 'state', `${YEARS_FILL_TOOL}-${dbName}-${APPLY ? 'apply' : 'dryrun'}-${Date.now()}.json`), {
    tool: YEARS_FILL_TOOL,
    mode: APPLY ? 'apply' : 'dry-run',
    generatedAt: readAt,
    changes,
    dbName,
    issueType,
    freshOfs,
  });
  console.log(`issue type: ${JSON.stringify(issueType)}`);
  console.log(`fresh/OFS: ${JSON.stringify(freshOfs)}`);
  const failed = (issueType?.failed ?? 0) + freshOfs.failed;
  const aborted = issueType?.abortedReason ?? freshOfs.abortedReason;
  console.log(`ledger ${ledger}; values ${APPLY ? 'filled' : 'to fill'} ${changes.length}; failed ${failed}${aborted ? `; ABORTED: ${aborted}` : ''}${APPLY ? '' : ' (dry run, nothing written)'}`);
  return failed > 0 || aborted ? 2 : 0;
}

/** True when the IPO has no details row or every named column is NULL (dry run only). */
async function isBlank(ipoId: string, columns: readonly ('issue_type' | 'fresh_issue' | 'ofs_issue')[]): Promise<boolean> {
  const res = (await db.execute(sql`SELECT issue_type::text AS issue_type, fresh_issue::text AS fresh_issue, ofs_issue::text AS ofs_issue
    FROM ipo_details WHERE ipo_id = ${ipoId} LIMIT 1`)) as unknown as { rows: Array<Record<string, string | null>> };
  const row = res.rows[0];
  return !row || columns.every((c) => row[c] === null);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main()
    .then((code) => process.exit(code))
    .catch((e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error({ error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${YEARS_FILL_TOOL} crashed`);
      process.exit(2);
    });
}
