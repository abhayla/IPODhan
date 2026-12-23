/**
 * E-bse-ipo-no-gap: give a stored IPO row that holds no BSE_IPO_NO source key its key, read from BSE's own detail
 * records. The repair half of the fix; the live half is the same pass inside the closed-row reconcile
 * (`src/services/bse-ipo-no-link.ts`, OD-187). Class: offering_type IPO, not hidden, no BSE_IPO_NO key in any state.
 *
 * Linked only when the exact normalized name, the open date, the close date (an extended issue: the open date only)
 * and the price max agree with exactly one BSE record, the number is held by no row, and no other stored row shares
 * the name (`src/services/bse-ipo-no-link-plan.ts`). Writes the key through `recordSourceKeys` (OD-85, with the bind
 * re-check) and `ipos.bse_ipo_no` through `recordBseDiscoveryMetadata`, one transaction per row. No field value.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/link-bse-ipo-no.ts
 *   npx tsx scripts/link-bse-ipo-no.ts --apply --expect-db ipodhan_staging
 * One run reads every unbound number from the top of BSE's numbers down to the records that are older than the oldest
 * row it judges (rows opened in the last 400 days), 1 a second, because two records of one issue must be judged
 * together. --from/--to only widen the starting range, in either order. If the read stops short (a failed read, or more
 * than --cap), nothing is linked. Every stored row gets a verdict or a
 * SKIPPED line with its reason.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, configureUtcTimestampParsing } from '@ipodhan/shared';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import logger from '../src/utils/logger.js';
import { assertNoSchemaDrift, openRepairDb, readExpectDbFlag, writeLedgerFile, type RepairLedgerFieldChange } from './lib/repair-tool.js';
import { fetchBSEDetail } from '../src/scrapers/bse-api-scraper.js';
import { BSE_KEY_TOOL, repairNumberRange } from '../src/services/bse-ipo-no-link-plan.js';
import { REPAIR_COVERS_DAYS, loadBoundNumbers, runBseKeyPass } from '../src/services/bse-ipo-no-link.js';

configureUtcTimestampParsing();

const DEFAULT_CAP = 1000;

function numberFlag(name: string): number | null {
  const i = process.argv.indexOf(name);
  if (i < 0) return null;
  const n = Number(process.argv[i + 1]);
  return Number.isInteger(n) && n > 0 ? n : NaN;
}

async function main(): Promise<number> {
  const APPLY = process.argv.includes('--apply');
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${BSE_KEY_TOOL} (E-bse-ipo-no-gap) ${APPLY ? 'APPLY' : 'DRY-RUN'}`);
  if (APPLY && !expectDb) {
    console.error(`${BSE_KEY_TOOL}: --apply needs --expect-db <name>; refusing.`);
    return 1;
  }
  const from = numberFlag('--from');
  const to = numberFlag('--to');
  const cap = numberFlag('--cap') ?? DEFAULT_CAP;
  if (Number.isNaN(from) || Number.isNaN(to) || Number.isNaN(cap)) {
    console.error(`${BSE_KEY_TOOL}: --from, --to and --cap need positive integers; refusing.`);
    return 2;
  }
  const { dbName } = await openRepairDb(db, { apply: APPLY, allowProd: process.argv.includes('--allow-prod'), toolName: BSE_KEY_TOOL, expectDb });
  await assertNoSchemaDrift(db, { apply: APPLY, toolName: BSE_KEY_TOOL });

  // app-clock-ok: an IST calendar day, only for the closed-within window (null in repair mode, so unused) and the ledger name
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - REPAIR_COVERS_DAYS * 86_400_000).toISOString().slice(0, 10);
  const bound = await loadBoundNumbers(db as never, since);
  const window = repairNumberRange(bound.all, bound.recent, from, to);
  if (!window) {
    console.error(`${BSE_KEY_TOOL}: no row opened in the last ${REPAIR_COVERS_DAYS} days holds a BSE number; no window to read.`);
    return 2;
  }
  const numbers: number[] = [];
  for (let n = window.hi; n >= window.lo; n--) numbers.push(n);
  console.log(`starting range ${window.hi}..${window.lo}, cap ${cap}`);

  const readAt = new Date().toISOString();
  const result = await runBseKeyPass({
    db: db as never,
    today,
    apply: APPLY,
    boundBy: BSE_KEY_TOOL,
    mode: 'repair',
    numbers,
    readCap: cap,
    fetchDetail: fetchBSEDetail,
    onDecision: (d) =>
      console.log(
        `${d.verdict.padEnd(12)} ${d.row.slug} [${d.row.status}] "${d.row.companyName}" open ${d.row.openDate ?? 'none'}${d.detail ? ` -> BSE ${d.detail.ipoNo} "${d.detail.name}" ${d.detail.open}..${d.detail.close ?? '?'}` : ''}: ${d.reason}`
      ),
    onSkip: (row, reason) => console.log(`${'SKIPPED'.padEnd(12)} ${row.slug} [${row.status}] "${row.companyName}": ${reason}`),
  });
  const changes: RepairLedgerFieldChange[] = result.changes;
  console.log(
    `db=${dbName} numbers asked ${result.numbersPlanned}, read ${result.read}, failed reads ${result.readFailed}${result.fetchAborted ? ' (STOPPED: too many failed reads)' : ''}, non-IPO or unreadable records ${result.skippedRecords}`
  );
  console.log(`verdicts: ${JSON.stringify(result.counts)}`);
  console.log(
    `linked ${result.linked}; number filled from key ${result.filledSlugs.length}; changed since read ${result.changedSinceRead}; refused ${result.refusedSlugs.length}${result.refusedSlugs.length ? ` (${result.refusedSlugs.join(', ')})` : ''}; failed ${result.failed}${APPLY ? '' : ' (dry run, nothing written)'}`
  );
  if (result.incomplete) console.log(`INCOMPLETE: ${result.incomplete}; no row was linked`);

  const here = path.dirname(fileURLToPath(import.meta.url));
  const ledger = writeLedgerFile(path.join(here, 'state', `${BSE_KEY_TOOL}-${dbName}-${APPLY ? 'apply' : 'dryrun'}-${Date.now()}.json`), {
    tool: BSE_KEY_TOOL,
    mode: APPLY ? 'apply' : 'dry-run',
    generatedAt: readAt,
    changes,
    dbName,
    counts: result.counts,
  });
  console.log(`ledger ${ledger}`);
  return result.failed > 0 ? 2 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main()
    .then((code) => process.exit(code))
    .catch((e) => {
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      logger.error({ error: e instanceof Error ? e.message : String(e), cause: cause?.message, code: cause?.code }, `${BSE_KEY_TOOL} crashed`);
      process.exit(2);
    });
}
