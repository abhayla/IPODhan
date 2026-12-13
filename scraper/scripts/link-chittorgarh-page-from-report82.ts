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
 * (`src/services/chittorgarh-page-link-plan.ts`; the daily cycle runs the same pass, OD-187). Writes the link through
 * `IPORepository.updateDocumentSourceHints` (admin hold honoured) and the CG_PAGE_ID source key
 * through `recordSourceKeys` (OD-85), in one transaction per row. Writes no field value.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/link-chittorgarh-page-from-report82.ts
 *   npx tsx scripts/link-chittorgarh-page-from-report82.ts --apply --expect-db ipodhan_staging
 * Options: --ipo <uuid[,uuid]> limits the rows; --report-file <json> reads saved report rows, no network.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, configureUtcTimestampParsing } from '@ipodhan/shared';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import logger from '../src/utils/logger.js';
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
import { PAGE_LINK_TOOL, type ReportPage, type StoredRow } from '../src/services/chittorgarh-page-link-plan.js';
import { applyPageLink, runPageLinkPass } from '../src/services/chittorgarh-page-link.js';

configureUtcTimestampParsing();

const CATEGORIES = ['mainboard', 'sme'] as const;

async function loadRecords(reportFile: string | undefined): Promise<{ records: Array<Record<string, unknown>>; reportRows: number }> {
  let all: Array<Record<string, unknown>> = [];
  if (reportFile) {
    all = JSON.parse(fs.readFileSync(reportFile, 'utf8')) as Array<Record<string, unknown>>;
  } else {
    for (const year of report82Years()) {
      for (const category of CATEGORIES) all.push(...((await fetchReport82CurrentYear(category, year)) as Array<Record<string, unknown>>));
    }
  }
  return { records: all, reportRows: all.length };
}

/** Kept for callers that hold no db handle (the integration test): the live pass's own write. */
export const applyLink = (row: StoredRow, page: ReportPage, redis: unknown) => applyPageLink(db as never, row, page, redis as never);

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
  const { records, reportRows } = await loadRecords(collectFlagValues(process.argv, '--report-file')[0]);
  const guard = APPLY ? guardCacheInvalidation({ dbName, toolName: PAGE_LINK_TOOL, keys: ['ipo:detail:*'] }) : { blocked: true };
  const redis = guard.blocked ? createNoopRedisClient() : getRedisClient();
  console.log(`scope = ${describeIpoScope(ipoScope.ipoIds)}`);
  const result = await runPageLinkPass({
    db: db as never,
    redis: redis as never,
    records,
    apply: APPLY,
    onlyIpoIds: new Set(ipoScope.ipoIds),
    onDecision: (d) => console.log(`${d.verdict.padEnd(17)} ${d.row.slug} [${d.row.status}] "${d.row.companyName}" open ${d.row.openDate ?? 'none'}${d.page ? ` -> "${d.page.name}" ${d.page.url}` : ''}: ${d.reason}`),
    onError: (d, e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error({ slug: d.row.slug, ipoId: d.row.id, error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${PAGE_LINK_TOOL} write failed`);
    },
  });
  console.log(`db=${dbName} stored rows=${result.storedRows} without a page link=${result.decisions.length} report rows=${reportRows} list pages=${result.pages}`);
  const counts = result.counts;
  const changes: RepairLedgerFieldChange[] = result.changes;
  const written = result.linked;
  const skipped = result.changedSinceRead;
  const failed = result.failed;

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
