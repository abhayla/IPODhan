/**
 * Row E-ipo-details-exchanges-both: sets `ipo_details.exchanges` to `ipos.listing_exchanges` (blank when unknown)
 * on rows that show both boards without proof. The rule is `decideDetailsExchanges`; the cause (a column default)
 * is removed by a migration in the same change.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/repair-details-exchanges.ts
 *   npx tsx scripts/repair-details-exchanges.ts --apply --expect-db ipodhan_staging
 * Exit codes: 0 done or dry run complete; 1 a write failed, was held, or rows remain; 2 usage or guard refusal.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, configureUtcTimestampParsing } from '@ipodhan/shared';
import { decideDetailsExchanges } from '../src/services/details-exchanges-decision.js';
import {
  DETAILS_EXCHANGES_REPAIR_TOOL as TOOL, applyDetailsExchangesRepair, findTwoBoardDetailRows,
} from '../src/services/details-exchanges-repair.js';
import { invalidateIPOCaches } from '../src/services/cache-invalidator.js';
import { guardCacheInvalidation, openRepairDb, readExpectDbFlag } from './lib/repair-tool.js';

configureUtcTimestampParsing();

const show = (v: readonly string[] | null) => (v === null ? 'blank' : `[${v.join(',')}]`);

async function main(): Promise<number> {
  const apply = process.argv.includes('--apply');
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${TOOL} ${apply ? 'APPLY' : 'DRY-RUN'}`);
  if (apply && !expectDb) {
    console.error(`${TOOL}: --apply needs --expect-db <name>; refusing.`);
    return 2;
  }
  const { dbName } = await openRepairDb(db, { apply, allowProd: process.argv.includes('--allow-prod'), toolName: TOOL, expectDb });
  const rows = await findTwoBoardDetailRows(db);
  const todo = rows.flatMap((row) => {
    const decision = decideDetailsExchanges(row);
    if (decision.action !== 'SET') return [];
    console.log(`${row.slug} [${row.segment} ${row.status}] ${show(row.details)} -> ${show(decision.value)} (source=${row.detailsSource ?? 'none'})`);
    return [row];
  });
  console.log(`db=${dbName} two-board detail rows=${rows.length} to change=${todo.length}`);
  if (!apply) return 0;

  const guard = guardCacheInvalidation({ dbName, toolName: TOOL, keys: ['ipo:detail:*', 'ipo:list:*', 'ipo:search:*'] });
  if (guard.blocked) return 2;
  const redis = getRedisClient();
  let written = 0;
  let failed = 0;
  for (const row of todo) {
    try {
      const outcome = await applyDetailsExchangesRepair(db, row.id);
      if (outcome !== 'WRITTEN') {
        failed++;
        console.error(`${row.slug}: not changed (${outcome})`);
        continue;
      }
      written++;
      await invalidateIPOCaches(redis, row.id, row.slug);
    } catch (e) {
      failed++;
      const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
      console.error(`${row.slug}: ${e instanceof Error ? e.message : String(e)} cause=${cause?.message} code=${cause?.code}`);
    }
  }
  console.log(`written=${written} failed=${failed} of ${todo.length}`);
  return failed > 0 ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
    console.error(`${TOOL} crashed: ${e instanceof Error ? e.message : String(e)} cause=${cause?.message} code=${cause?.code}`);
    process.exit(2);
  });
