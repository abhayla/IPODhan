/**
 * Row E-nse-listed-flag-wrong: narrows LISTED rows that store both exchanges when the exchanges' own lists bear out
 * only one (or, for SME, neither: the list is then emptied, never guessed). The rule is `decideVenues`
 * (src/services/listing-venue-evidence.ts). The write doors that could add the second board are fixed in the same PR.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/repair-listing-venues.ts
 *   npx tsx scripts/repair-listing-venues.ts --apply --expect-db ipodhan_staging
 * Exit codes: 0 done or dry run complete; 1 a write failed, was held, or rows remain; 2 usage or guard refusal.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import { db, getRedisClient, configureUtcTimestampParsing } from '@ipodhan/shared';
import { fetchNseEquityMasters, fetchNseTrustMasterRows, indexNseMasterRows } from '../src/scrapers/nse-equity-master.js';
import { fetchBseScripMaster } from '../src/scrapers/bse-scrip-master.js';
import { decideVenues, venuePresence } from '../src/services/listing-venue-evidence.js';
import { LISTING_VENUE_REPAIR_TOOL as REPAIR_TOOL, applyListingVenueRepair, findTwoVenueRows } from '../src/services/listing-venue-repair.js';
import { invalidateIPOCaches } from '../src/services/cache-invalidator.js';
import { guardCacheInvalidation, openRepairDb, readExpectDbFlag } from './lib/repair-tool.js';

configureUtcTimestampParsing();

async function loadMasters() {
  const equity = await fetchNseEquityMasters();
  // The NSE fetch swallows its errors; a missing file would read as "not listed on NSE" for every row.
  for (const board of ['MAIN', 'SME'] as const) {
    const n = equity.rows.filter((r) => r.board === board).length;
    if (n < 100) throw new Error(`NSE ${board} master has ${n} rows; refusing to judge absence from a partial list`);
  }
  const nse = indexNseMasterRows([...equity.rows, ...(await fetchNseTrustMasterRows())]);
  const bse = await fetchBseScripMaster();
  // About 5,000 active scrips; a short list would read as "not listed on BSE".
  if (bse.rows.length < 3000) throw new Error(`BSE scrip list has ${bse.rows.length} rows; refusing to judge absence from a partial list`);
  return { nse, bse };
}

async function main(): Promise<number> {
  const apply = process.argv.includes('--apply');
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${REPAIR_TOOL} ${apply ? 'APPLY' : 'DRY-RUN'}`);
  if (apply && !expectDb) {
    console.error(`${REPAIR_TOOL}: --apply needs --expect-db <name>; refusing.`);
    return 2;
  }
  const { dbName } = await openRepairDb(db, { apply, allowProd: process.argv.includes('--allow-prod'), toolName: REPAIR_TOOL, expectDb });
  const { nse, bse } = await loadMasters();
  const rows = await findTwoVenueRows(db);
  const counts: Record<string, number> = {};
  const todo = rows.flatMap((row) => {
    const presence = venuePresence(row, nse, bse);
    const decision = decideVenues({ segment: row.segment, stored: row.stored, storedSource: row.storedSource, ...presence });
    counts[decision.reason] = (counts[decision.reason] ?? 0) + 1;
    if (decision.reason !== 'BOTH_LIST_IT') {
      const next = decision.action === 'SET' ? `[${decision.value.join(',')}]` : 'kept';
      console.log(`${row.slug} [${row.segment}] [${row.stored.join(',')}] -> ${next} (${decision.reason}, source=${row.storedSource ?? 'none'}, onNse=${presence.onNse} onBse=${presence.onBse})`);
    }
    return decision.action === 'SET' ? [{ row, value: decision.value }] : [];
  });
  console.log(`db=${dbName} two-exchange listed rows=${rows.length} to change=${todo.length} verdicts=${JSON.stringify(counts)}`);
  if (!apply) return 0;

  const guard = guardCacheInvalidation({ dbName, toolName: REPAIR_TOOL, keys: ['ipo:detail:*', 'ipo:list:*', 'ipo:search:*'] });
  if (guard.blocked) return 2;
  const redis = getRedisClient();
  let written = 0;
  let failed = 0;
  for (const { row, value } of todo) {
    try {
      if ((await applyListingVenueRepair(db, redis, row, value)) === 'HELD') {
        failed++;
        console.error(`${row.slug}: held by the admin, not changed`);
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
    console.error(`${REPAIR_TOOL} crashed: ${e instanceof Error ? e.message : String(e)} cause=${cause?.message} code=${cause?.code}`);
    process.exit(2);
  });
