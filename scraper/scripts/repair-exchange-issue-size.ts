/**
 * Row E-exchange-size-repair: replaces every exchange-written `ipos.issue_size` of a non-rights offer with the figure
 * its filed documents print, or blanks it. The rule is `decideExchangeIssueSize`
 * (src/services/exchange-issue-size-repair.ts). Run only after PR 2048 (no new exchange sizes) is live.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/repair-exchange-issue-size.ts
 *   npx tsx scripts/repair-exchange-issue-size.ts --apply --expect-db ipodhan_staging
 * `--rows-file <json>` plans saved rows (PlannedRow[]) with no database; it cannot be applied.
 * Exit codes: 0 done or dry run complete; 1 a write failed or rows remain; 2 usage or guard refusal.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import fs from 'node:fs';
import { db, getRedisClient, configureUtcTimestampParsing } from '@ipodhan/shared';
import {
  REPAIR_TOOL,
  applyExchangeSizeRepair,
  decideExchangeIssueSize,
  findExchangeSizeRows,
  type PlannedRow,
} from '../src/services/exchange-issue-size-repair.js';
import { invalidateIPOCaches } from '../src/services/cache-invalidator.js';
import { guardCacheInvalidation, openRepairDb, readExpectDbFlag, collectFlagValues } from './lib/repair-tool.js';

configureUtcTimestampParsing();

const crore = (v: string | null) => (v === null ? 'blank' : `${(Number(v) / 1e7).toFixed(2)} cr`);

function plan(rows: PlannedRow[]) {
  const counts: Record<string, number> = {};
  const planned = rows.map((row) => {
    const decision = decideExchangeIssueSize(row);
    const key = decision.action === 'WRITE' ? 'WRITE' : `${decision.action}:${decision.reason}`;
    counts[key] = (counts[key] ?? 0) + 1;
    const next = decision.action === 'WRITE' ? `${crore(decision.value)} (${decision.docType})` : decision.action === 'BLANK' ? `blank (${decision.reason})` : `kept (${decision.reason})`;
    console.log(`${row.slug} [${row.status} ${row.offeringType}] ${crore(row.stored)} (${row.source}) -> ${next}`);
    return { row, decision };
  });
  return { planned, counts };
}

async function main(): Promise<number> {
  const apply = process.argv.includes('--apply');
  const rowsFile = collectFlagValues(process.argv, '--rows-file')[0];
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${REPAIR_TOOL} ${apply ? 'APPLY' : 'DRY-RUN'}`);
  if (apply && (rowsFile || !expectDb)) {
    console.error(`${REPAIR_TOOL}: --apply needs --expect-db <name> and takes no --rows-file; refusing.`);
    return 2;
  }
  if (rowsFile) {
    const { planned, counts } = plan(JSON.parse(fs.readFileSync(rowsFile, 'utf8')) as PlannedRow[]);
    console.log(`rows=${planned.length} verdicts=${JSON.stringify(counts)} (from a saved file, nothing written)`);
    return 0;
  }
  const { dbName } = await openRepairDb(db, { apply, allowProd: process.argv.includes('--allow-prod'), toolName: REPAIR_TOOL, expectDb });
  const rows = await findExchangeSizeRows(db);
  const { planned, counts } = plan(rows);
  const todo = planned.filter((p) => p.decision.action !== 'KEEP').length;
  console.log(`db=${dbName} exchange-sourced rows before=${rows.length} to change=${todo} verdicts=${JSON.stringify(counts)}`);
  if (!apply) return 0;

  const guard = guardCacheInvalidation({ dbName, toolName: REPAIR_TOOL, keys: ['ipo:detail:*', 'ipo:list:*', 'ipo:search:*'] });
  if (guard.blocked) return 2;
  const redis = getRedisClient();
  const done: Record<string, number> = {};
  let failed = 0;
  for (const { row, decision } of planned) {
    if (decision.action === 'KEEP') continue;
    try {
      const out = await applyExchangeSizeRepair(db as never, redis, row, decision);
      done[out] = (done[out] ?? 0) + 1;
      if (out === 'WRITTEN' || out === 'BLANKED') await invalidateIPOCaches(redis, row.ipoId, row.slug);
    } catch (e) {
      failed++;
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      console.error(`${row.slug}: ${e instanceof Error ? e.message : String(e)} cause=${cause?.message} code=${cause?.code}`);
    }
  }
  const after = (await findExchangeSizeRows(db)).filter((r) => decideExchangeIssueSize(r).action !== 'KEEP').length;
  console.log(`done=${JSON.stringify(done)} failed=${failed} exchange-sourced rows still to change after=${after}`);
  return failed > 0 || after > 0 ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
    console.error(`${REPAIR_TOOL} crashed: ${e instanceof Error ? e.message : String(e)} cause=${cause?.message} code=${cause?.code}`);
    process.exit(2);
  });
