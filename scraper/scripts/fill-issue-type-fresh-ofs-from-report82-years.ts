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
 * DRY-RUN by default (admin holds are not probed in a dry run, because a probe files an admin
 * notification). `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/fill-issue-type-fresh-ofs-from-report82-years.ts
 *   npx tsx scripts/fill-issue-type-fresh-ofs-from-report82-years.ts --apply --expect-db ipodhan_staging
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
import { fetchReport82CurrentYear } from './lib/chittorgarh-report82-discovery.js';
import { report82Years } from './repair-issue-size-from-report82.js';

configureUtcTimestampParsing();

export const YEARS_FILL_TOOL = 'fill-issue-type-fresh-ofs-from-report82-years';
const CATEGORIES = ['mainboard', 'sme'] as const;

async function loadReport(reportFile: string | undefined): Promise<Array<Record<string, unknown>>> {
  if (reportFile) return JSON.parse(fs.readFileSync(reportFile, 'utf8')) as Array<Record<string, unknown>>;
  const all: Array<Record<string, unknown>> = [];
  for (const year of report82Years()) {
    for (const category of CATEGORIES) all.push(...((await fetchReport82CurrentYear(category, year)) as Array<Record<string, unknown>>));
  }
  return all;
}

async function main(): Promise<number> {
  const APPLY = process.argv.includes('--apply');
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${YEARS_FILL_TOOL} ${APPLY ? 'APPLY' : 'DRY-RUN'}`);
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
  const note = (ipoId: string, field: string, after: string) => {
    changes.push({ table: 'ipo_details', rowKey: ipoId, field, before: null, after });
    console.log(`${APPLY ? 'FILLED' : 'WOULD_FILL'} ${ipoId} ${field} = ${after}`);
  };

  const base = makeIssueTypeJobDeps(db as never, writer, new FieldSourcesRepository(db, redis) as never, protect, logger as never);
  base.fetchReport = async () => records;
  const liveFillIssueType = base.fillIssueTypeIfNull;
  base.fillIssueTypeIfNull = async (ipoId, issueType) => {
    // The dry run cannot ask the guarded writer whether the column is blank, so it reads it.
    const wrote = APPLY ? await liveFillIssueType(ipoId, issueType) : await isBlank(ipoId, ['issue_type']);
    if (wrote) note(ipoId, 'issue_type', issueType);
    return wrote;
  };
  const split = makeFreshOfsJobDeps(base, writer, protect);
  const liveFillSplit = split.fillFreshOfsIfNull;
  split.fillFreshOfsIfNull = async (ipoId, values) => {
    const wrote = APPLY
      ? await liveFillSplit(ipoId, values)
      : { fresh: await isBlank(ipoId, ['fresh_issue']), ofs: await isBlank(ipoId, ['ofs_issue']) };
    if (wrote.fresh) note(ipoId, 'fresh_issue', values.freshIssue);
    if (wrote.ofs) note(ipoId, 'ofs_issue', values.ofsIssue);
    return wrote;
  };
  if (!APPLY) {
    for (const d of [base, split]) {
      d.isWriteAllowed = async () => true;
      d.ensureDetailsRow = async () => false;
      d.trackFieldUpdate = async () => undefined;
    }
  }

  const issueType = await runIssueTypeFillJob(base);
  const freshOfs = await runFreshOfsFillJob(split);
  const here = path.dirname(fileURLToPath(import.meta.url));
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
  const failed = issueType.failed + freshOfs.failed;
  const aborted = issueType.abortedReason ?? freshOfs.abortedReason;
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
