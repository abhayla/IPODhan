/**
 * Row E-listing-price-open: rewrites the listing figures of every listed IPO from the exchanges' daily files (listing
 * price = opening price, close beside it, gain from the open) and fills a blank ISIN from the same file row. The
 * decision is `decideListingDay`, the one the live listing step uses; this run only drops its 45-day window.
 * A row no file backs keeps its stored figure and is shown blank by the readers.
 *
 * DRY-RUN by default. `--apply` needs `--expect-db <name>`; production also needs `--allow-prod`.
 *   npx tsx scripts/repair-listing-day-prices.ts
 *   npx tsx scripts/repair-listing-day-prices.ts --apply --expect-db ipodhan_staging
 * `--rows-file <json>` plans saved rows (ListingDayCandidate[]) with no database; it cannot be applied.
 * Exit codes: 0 done or dry run complete; 1 a write or a file read failed; 2 usage or guard refusal.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import fs from 'node:fs';
import { db, getRedisClient, configureUtcTimestampParsing } from '@ipodhan/shared';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { fetchDailyFile } from '../src/scrapers/exchange-daily-file.js';
import {
  runListingDayPrices,
  selectListingDayCandidates,
  type ListingDayCandidate,
  type ListingDayPrice,
} from '../src/scrapers/listing-day-price-step.js';
import { LISTING_DAY_TOOL, listingDayWriter, loadListingDayRows } from '../src/services/listing-day-price-store.js';
import { invalidateHistoryCache } from '../src/services/cache-invalidator.js';
import { createNoopRedisClient, guardCacheInvalidation, openRepairDb, readExpectDbFlag, collectFlagValues } from './lib/repair-tool.js';
import { listingDayCounts } from './lib/listing-day-counts.js';

configureUtcTimestampParsing();

async function main(): Promise<number> {
  const apply = process.argv.includes('--apply');
  const rowsFile = collectFlagValues(process.argv, '--rows-file')[0];
  const expectDb = readExpectDbFlag(process.argv);
  console.log(`${LISTING_DAY_TOOL} ${apply ? 'APPLY' : 'DRY-RUN'}`);
  if (apply && (rowsFile || !expectDb)) {
    console.error(`${LISTING_DAY_TOOL}: --apply needs --expect-db <name> and takes no --rows-file; refusing.`);
    return 2;
  }

  let rows: ListingDayCandidate[];
  // A blocked cache step (this box's Redis is not the slot's) never stops the write; the notice names the keys.
  let cacheBlocked = false;
  if (rowsFile) {
    rows = JSON.parse(fs.readFileSync(rowsFile, 'utf8')) as ListingDayCandidate[];
  } else {
    const { dbName } = await openRepairDb(db, { apply, allowProd: process.argv.includes('--allow-prod'), toolName: LISTING_DAY_TOOL, expectDb });
    cacheBlocked = apply && guardCacheInvalidation({ dbName, toolName: LISTING_DAY_TOOL, keys: ['ipo:detail:*', 'ipos:history:*'] }).blocked;
    rows = await loadListingDayRows();
    console.log(`db=${dbName}`);
  }

  const redis = !apply ? null : cacheBlocked ? (createNoopRedisClient() as unknown as ReturnType<typeof getRedisClient>) : getRedisClient();
  const write = redis ? listingDayWriter(redis) : null;
  const planned: Array<{ row: ListingDayCandidate; price: ListingDayPrice }> = [];
  const summary = await runListingDayPrices(selectListingDayCandidates(rows, istDayIso(), null), {
    fetchFile: fetchDailyFile,
    write: async (row, price) => {
      if (write) await write(row, price);
      planned.push({ row, price });
      const was = row.storedListingPrice === null ? 'blank' : String(row.storedListingPrice);
      if (row.movedFrom) console.log(`${row.slug} listing date ${row.movedFrom} -> ${row.listingDate} (first trading day, ${price.exchange})`);
      console.log(`${row.slug} ${was} -> ${price.open} (close ${price.close}, gain ${price.gainPercent === null ? 'blank (no issue price)' : `${price.gainPercent}%`}, ${price.exchange}${row.isin ? '' : `, ISIN ${price.isin}`})`);
    },
  });
  if (redis && !cacheBlocked && planned.length > 0) await invalidateHistoryCache(redis);

  for (const line of summary.changed) console.log(`changed ${line}`);
  if (summary.otherExchange.length > 0) console.log(`kept, only the other exchange had a row (${summary.otherExchange.length}): ${summary.otherExchange.join(', ')}`);
  for (const [reason, slugs] of Object.entries(summary.none)) console.log(`blank ${reason} (${slugs.length}): ${slugs.join(', ')}`);
  console.log(`counts=${JSON.stringify(listingDayCounts(rows, planned))} failed=${summary.failed.length} fileErrors=${summary.fileErrors.length}`);
  for (const line of [...summary.failed, ...summary.fileErrors]) console.error(line);
  return summary.failed.length + summary.fileErrors.length > 0 ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    const cause = (e as { cause?: { message?: string; code?: string } })?.cause;
    console.error(`${LISTING_DAY_TOOL} crashed: ${e instanceof Error ? e.message : String(e)} cause=${cause?.message} code=${cause?.code}`);
    process.exit(2);
  });
