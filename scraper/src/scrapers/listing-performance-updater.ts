/**
 * Listing Performance Updater
 *
 * Keeps `listing_performance` current for every LISTED IPO: the real day-1
 * listing price, the issue price, the listing gain, and the latest traded price
 * with its gain-since-issue.
 *
 * The LISTING PRICE a reader sees is the exchange's opening price (`listing-day-price-step.ts`). The report's figure
 * below is the day-1 close.
 *
 * ROOT-CAUSE HISTORY (GitHub #139) - read before changing the data source
 * ----------------------------------------------------------------------
 * This module used to read the listing price from `nseData.listingPrice`, an
 * OPTIONAL field on `NSEPastIPOResponse`. NSE's /api/public-past-issues has
 * never actually returned that field (verified live 2026-08-22: 0 of 1411
 * records carry it; the payload is company/symbol/htmSym/ipoStartDate/
 * ipoEndDate/linkRemovalDate/priceRange/issuePrice/listingDate/securityType).
 * So `listingPrice` - and `listingGainPercent`, which is derived from it - was
 * `null` for EVERY IPO. Prod's `listing_performance.listing_price` is NOT NULL,
 * so all 243 upserts failed with SQLSTATE 23502 on every cycle, for seven weeks,
 * while the log line only ever said "Failed to upsert listing performance"
 * because the repository's `DatabaseError` wrapper kept the real error in
 * `cause` and the caller logged `error.message`.
 *
 * Three things changed and must stay changed:
 *  1. The listing price now comes from Chittorgarh report-25 - the only reachable
 *     source publishing a real day-1 close for mainboard AND SME (NSE is
 *     bot-blocked; BSE StockReachGraph returns only the current intraday
 *     series). Matching and record-building reuse the tested pure core in
 *     `services/listing-reconciliation.ts`.
 *  2. An IPO with no usable listing price is SKIPPED, not attempted. Writing an
 *     all-null row is not success - it publishes a blank listing gain to users.
 *  3. Every DB failure logs its Postgres cause (SQLSTATE, column, constraint,
 *     DETAIL) via `describeDbCause`, so the next regression is diagnosable from
 *     the first log line instead of taking seven weeks.
 *
 * The per-IPO NSE quote-API and BSE StockReachGraph calls were removed in the
 * same change: both are bot-blocked from the production hosts and returned null
 * for every symbol, contributing nothing but ~24s of sleep per cycle.
 * Chittorgarh report-25 already carries the current BSE/NSE price and gain in
 * the same row.
 */

import { pathToFileURL } from 'node:url';
import { and, eq, or, sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { db } from '@ipodhan/shared/db';
import { getRedisClient } from '@ipodhan/shared/cache/redis-client';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import { invalidateHistoryCache } from '../services/cache-invalidator.js';
import { describeDbCause } from '@ipodhan/shared/errors/db-cause';
import { fetchChittorgarhListingRows } from './chittorgarh-listing-scraper.js';
import type { StuckIpo } from '../services/listing-reconciliation.js';
import { planListingPerformanceUpdates, withoutBlockedListingPrices } from './listing-performance-plan.js';
import { makePageJudge } from '../services/page-link-gate.js';
import { REPORT_GAP_REASONS, runListingPageFallback, selectPageCandidates, storedRowsWithoutPrice, type PageCandidate } from './listing-page-fallback.js';
import { fetchChittorgarhDetailHtml } from './chittorgarh-detail-sector.js';
import { ChittorgarhPartialReadError } from './nse-host-guard.js';
import logger from '../utils/logger.js';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { fetchDailyFile } from './exchange-daily-file.js';
import { LIVE_WINDOW_DAYS, runListingDayPrices, selectListingDayCandidates } from './listing-day-price-step.js';
import { listingDayWriter, loadListingDayRows, loadListingPriceBlockedIds } from '../services/listing-day-price-store.js';
import { runDailyCloses } from './daily-close-step.js';
import { dailyCloseWriter, loadDailyCloseCandidates } from '../services/daily-close-store.js';
import { runShareActions } from './share-action-step.js';
import { loadShareActionCandidates, shareActionDeps } from '../services/share-action-store.js';

export interface ListingPerformanceUpdateResult {
  totalListedIPOs: number;
  existingRecords: number;
  newRecordsCreated: number;
  recordsUpdated: number;
  /** IPOs with no usable listing price this cycle - expected, not an error. */
  skipped: number;
  /** Real write failures. A healthy cycle has 0 here. */
  failures: number;
  duration: number;
  timestamp: string;
  /** Why the listing report could not be read; the rest of the step still ran. */
  sourceReadFailure?: string;
}

/**
 * Fiscal-year x category windows to pull from Chittorgarh report-25. Covers the
 * current and previous two Indian fiscal years, which is where every IPO that
 * can still move a listing gain lives. Both `year` values that report-25
 * accepts for a range are requested because the report keys some rows off the
 * calendar year and some off the fiscal year.
 */
export function recentFiscalYears(now: Date): Array<{ year: number; range: string }> {
  // Indian FY starts in April: months 0-2 (Jan-Mar) still belong to the prior FY.
  const fyStart = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const windows: Array<{ year: number; range: string }> = [];
  for (let i = 0; i < 3; i++) {
    const start = fyStart - i;
    const range = `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
    windows.push({ year: start + 1, range });
    windows.push({ year: start, range });
  }
  return windows;
}

/**
 * Main function to update listing performance for all LISTED IPOs.
 */
export async function updateListingPerformance(): Promise<ListingPerformanceUpdateResult> {
  const startTime = Date.now();
  const timestamp = new Date().toISOString();

  logger.info('Starting listing performance update');

  let totalListedIPOs = 0;
  let existingRecords = 0;
  let newRecordsCreated = 0;
  let recordsUpdated = 0;
  let skipped = 0;
  let failures = 0;
  let skipReasons: Record<string, number> = {};

  try {
    const redis = getRedisClient();
    const repository = new ListingPerformanceRepository(db, redis);

    // Step 1: every LISTED IPO, with the fields the matcher needs
    // (ISIN > symbol > slug > normalized name).
    const listedIPOsResult = await db.query.ipos.findMany({
      // OD-190: a CLOSED IPO whose listing date has passed is read too. Its listing price is the evidence
      // that flips it to LISTED (the web status updater), so a tentative Chittorgarh date cannot strand it.
      where: or(
        eq(schema.ipos.status, 'LISTED'),
        and(eq(schema.ipos.status, 'CLOSED'), sql`${schema.ipos.listingDate} <= (now() AT TIME ZONE 'Asia/Kolkata')::date`)
      ),
      columns: {
        id: true,
        companyName: true,
        slug: true,
        symbol: true,
        isin: true,
        segment: true,
        offeringType: true,
        status: true,
        openDate: true,
        closeDate: true,
        listingDate: true,
        priceRangeMax: true,
        issueSize: true,
        verifierUrl: true,
        listingPriceHistorical: true,
      },
    });

    totalListedIPOs = listedIPOsResult.length;
    logger.info({ totalListedIPOs }, 'Found LISTED IPOs in database');

    const ipos: StuckIpo[] = listedIPOsResult.map((i) => ({
      id: i.id,
      companyName: i.companyName,
      slug: i.slug,
      symbol: i.symbol ?? null,
      isin: i.isin ?? null,
      segment: i.segment ?? null,
      offeringType: i.offeringType as string,
      status: i.status as string,
      openDate: i.openDate ?? null,
      closeDate: i.closeDate ?? null,
      listingDate: i.listingDate ?? null,
      priceRangeMax: i.priceRangeMax ?? null,
      issueSize: i.issueSize ?? null,
    }));

    // Listing price = the exchange's opening price, read before the report so the report finds those rows taken.
    const exchangeWritten = await readListingDayPrices(redis);

    // Step 2: the aggregator's day-1 close: evidence that an IPO listed, never shown as its listing price.
    let listingRows: Awaited<ReturnType<typeof fetchChittorgarhListingRows>> = [];
    let sourceReadFailure: string | undefined;
    try {
      listingRows = await fetchChittorgarhListingRows(recentFiscalYears(new Date()));
    } catch (error) {
      // Listing rows are written one IPO at a time, so the half that answered is still used.
      if (error instanceof ChittorgarhPartialReadError) listingRows = error.rows as typeof listingRows;
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : '';
      sourceReadFailure = `${error instanceof Error ? error.message : String(error)}${cause ? `: ${cause}` : ''}`;
      logger.error({ error: sourceReadFailure }, 'Listing report read failed - the other listing reads still run');
    }
    logger.info({ listingRows: listingRows.length }, 'Chittorgarh listing rows fetched');

    if (listingRows.length === 0) {
      // Nothing to write is a source outage, not 243 failures. Say so plainly.
      logger.error(
        { totalListedIPOs },
        'Listing source returned zero rows - skipping this cycle without writes'
      );
    }

    // Step 3: which IPOs already have a record (for the created/updated split).
    const existingPerformanceRecords = await db.query.listingPerformance.findMany({
      columns: { ipoId: true, dataSource: true, listingPrice: true, listingOpenPrice: true, listingGainPercent: true },
    });
    const existingIPOIds = new Set(existingPerformanceRecords.map((r) => r.ipoId));
    const storedByIpo = new Map(
      existingPerformanceRecords.map((r) => [r.ipoId, { dataSource: r.dataSource ?? null, listingPrice: r.listingPrice ?? null, listingOpenPrice: r.listingOpenPrice ?? null, listingGainPercent: r.listingGainPercent ?? null }])
    );
    existingRecords = existingPerformanceRecords.length;

    // Step 4: decide what to write (pure, unit-tested).
    let plan = planListingPerformanceUpdates(ipos, listingRows, storedByIpo);

    // E-listed-no-price: report 25 no longer reaches IPOs listed before 17 Dec 2025 and never carried some
    // SME rows. An IPO it has no row for, with no price stored anywhere, is read from its own Chittorgarh page.
    const reportGapIds = new Set(
      plan.skipped.filter((x) => (REPORT_GAP_REASONS as readonly string[]).includes(x.reason)).map((x) => x.ipoId)
    );
    const gapIpos = listedIPOsResult.map((i, n): PageCandidate => ({
      ...ipos[n],
      verifierUrl: i.verifierUrl ?? null,
      listingPriceHistorical: i.listingPriceHistorical ?? null,
    }));
    const pageCandidates = selectPageCandidates(reportGapIds, gapIpos, storedByIpo);
    const pageFallback = await runListingPageFallback(pageCandidates, storedByIpo, {
      fetchDetailHtml: fetchChittorgarhDetailHtml,
      pageIsOwn: makePageJudge(db as never),
    });
    plan.records.push(...pageFallback.records);
    const pricedByPage = new Set(pageFallback.records.map((r) => r.ipo.id));
    plan.skipped = plan.skipped.filter((x) => !pricedByPage.has(x.ipoId));
    plan = withoutBlockedListingPrices(plan, await loadListingPriceBlockedIds(), storedByIpo);
    logger.info(
      {
        candidates: pageCandidates.length,
        pagesRead: pageFallback.pagesRead,
        priced: pageFallback.records.map((r) => r.ipo.companyName),
        stillBlank: pageFallback.skipped,
        unread: pageFallback.unread,
        storedRowNoPrice: storedRowsWithoutPrice(reportGapIds, gapIpos, storedByIpo),
      },
      'Listing page fallback computed'
    );
    skipped = plan.skipped.length;

    skipReasons = plan.skipped.reduce<Record<string, number>>((acc, s) => {
      acc[s.reason] = (acc[s.reason] ?? 0) + 1;
      return acc;
    }, {});
    logger.info(
      {
        planned: plan.records.length,
        skipped,
        skipReasons,
        listingDateMismatch: plan.skipped.filter((x) => x.reason === 'listing-date-mismatch').map((x) => x.companyName),
      },
      'Listing performance plan computed'
    );

    // Step 5: write.
    for (const planned of plan.records) {
      try {
        await repository.upsert(planned.record);

        if (existingIPOIds.has(planned.ipo.id)) {
          recordsUpdated++;
        } else {
          newRecordsCreated++;
        }
      } catch (error) {
        failures++;
        // #139: log the Postgres cause, not just the wrapper's generic message.
        const cause = describeDbCause(error);
        logger.error(
          {
            ipoId: planned.ipo.id,
            symbol: planned.ipo.symbol,
            companyName: planned.ipo.companyName,
            matchMethod: planned.matchMethod,
            pgCode: cause.code,
            pgColumn: cause.column,
            pgConstraint: cause.constraint,
            pgDetail: cause.detail,
            errorChain: cause.chain,
          },
          'Failed to update listing performance for IPO'
        );
      }
    }

    // After the writes above, so a listing row made this run gets its end-of-day block. Actions come first: the
    // block is worked with them.
    await readShareActions(redis);
    await readDailyCloses(redis);

    const duration = Date.now() - startTime;

    const result: ListingPerformanceUpdateResult = {
      totalListedIPOs,
      existingRecords,
      newRecordsCreated,
      recordsUpdated,
      skipped,
      failures,
      duration,
      timestamp,
      ...(sourceReadFailure && { sourceReadFailure }),
    };

    logger.info(result, 'Listing performance update completed');
    printReport(result, skipReasons);

    // F1 (T-264): this write is the source of the issue price / listing gain %
    // rendered on /history. Nothing else purges `ipos:history:*`, so without
    // this the page can serve a stale snapshot for the full 24h TTL after a
    // real write. Event-driven: only worth purging when something changed.
    if (newRecordsCreated + recordsUpdated + exchangeWritten > 0) {
      await invalidateHistoryCache(redis);
    }

    return result;
  } catch (error) {
    const duration = Date.now() - startTime;
    const cause = describeDbCause(error);
    logger.error(
      {
        pgCode: cause.code,
        pgColumn: cause.column,
        pgConstraint: cause.constraint,
        pgDetail: cause.detail,
        errorChain: cause.chain,
        duration,
      },
      'Listing performance update failed'
    );

    return {
      totalListedIPOs,
      existingRecords,
      newRecordsCreated,
      recordsUpdated,
      skipped,
      failures: failures + 1,
      duration,
      timestamp,
    };
  }
}

/** Returns the number of IPOs written. A failure here never stops the report pass (non-fatal). */
async function readListingDayPrices(redis: ReturnType<typeof getRedisClient>): Promise<number> {
  try {
    const candidates = selectListingDayCandidates(await loadListingDayRows(), istDayIso(), LIVE_WINDOW_DAYS);
    const summary = await runListingDayPrices(candidates, { fetchFile: fetchDailyFile, write: listingDayWriter(redis) });
    logger.info({ ...summary }, 'Listing day prices read from the exchange daily files');
    if (summary.changed.length > 0) logger.warn({ changed: summary.changed }, 'Daily file replaced stored listing day prices');
    if (summary.failed.length > 0) logger.error({ failed: summary.failed }, 'Listing day price writes failed (non-fatal)');
    if (summary.fileErrors.length > 0) logger.warn({ fileErrors: summary.fileErrors }, 'Exchange daily file reads failed (retried next cycle)');
    await reportUnconfirmedListingPrices(redis);
    return summary.written.length;
  } catch (error) {
    logger.error({ errorChain: describeDbCause(error).chain }, 'Listing day price read failed (non-fatal)');
    return 0;
  }
}

/** Loaded on use: the digest and holiday modules are not part of the listing report's own imports. */
async function reportUnconfirmedListingPrices(redis: ReturnType<typeof getRedisClient>): Promise<void> {
  try {
    const today = istDayIso();
    const waiting = selectListingDayCandidates(await loadListingDayRows(), today, LIVE_WINDOW_DAYS);
    if (waiting.length === 0) return;
    const { reportUnconfirmedListingPrices: report } = await import('../services/listing-price-unconfirmed.js');
    await report(waiting, redis, today);
  } catch (error) {
    logger.warn({ error: error instanceof Error ? error.message : String(error) }, 'Unconfirmed listing price report failed (non-fatal)');
  }
}

/** Bonus issues and splits since listing. Non-fatal: an unread exchange is read again next cycle. */
async function readShareActions(redis: ReturnType<typeof getRedisClient>): Promise<void> {
  try {
    const today = istDayIso();
    const summary = await runShareActions(await loadShareActionCandidates(today), today, shareActionDeps(redis));
    logger.info({ ...summary }, 'Corporate actions read from the exchanges');
    if (summary.skippedDays.length > 0) logger.error({ errors: summary.skippedDays }, 'Corporate action read skipped a day file (non-fatal)');
    if (summary.errors.length > 0) logger.error({ errors: summary.errors }, 'Corporate action reads or writes failed (non-fatal)');
  } catch (error) {
    logger.error({ errorChain: describeDbCause(error).chain }, 'Corporate action read failed (non-fatal)');
  }
}

/** The share price history of listed IPOs. Non-fatal: the listing figures above are already written. */
async function readDailyCloses(redis: ReturnType<typeof getRedisClient>): Promise<void> {
  try {
    const today = istDayIso();
    const summary = await runDailyCloses(await loadDailyCloseCandidates(today), today, {
      fetchFile: fetchDailyFile,
      save: dailyCloseWriter(redis, today),
    });
    logger.info({ ...summary }, 'Daily closes read from the exchange daily files');
    if (summary.failed.length > 0) logger.error({ failed: summary.failed }, 'Daily close writes failed (non-fatal)');
    if (summary.fileErrors.length > 0) logger.warn({ fileErrors: summary.fileErrors }, 'Exchange daily file reads failed (retried next cycle)');
  } catch (error) {
    logger.error({ errorChain: describeDbCause(error).chain }, 'Daily close read failed (non-fatal)');
  }
}

function printReport(
  result: ListingPerformanceUpdateResult,
  skipReasons: Record<string, number>
): void {
  const pct = (n: number) =>
    result.totalListedIPOs > 0 ? Math.round((n / result.totalListedIPOs) * 100) : 0;
  const bar = '='.repeat(80);
  const covered = result.existingRecords + result.newRecordsCreated;

  console.log('\n' + bar);
  console.log('LISTING PERFORMANCE UPDATE REPORT');
  console.log(bar);
  console.log(`Timestamp: ${result.timestamp}`);
  console.log(`Duration: ${Math.round(result.duration / 1000)}s`);
  console.log('');
  console.log('Coverage:');
  console.log(`  Total LISTED IPOs: ${result.totalListedIPOs}`);
  console.log(`  Existing Records: ${result.existingRecords} (${pct(result.existingRecords)}%)`);
  console.log(`  New Records Created: ${result.newRecordsCreated}`);
  console.log(`  Records Updated: ${result.recordsUpdated}`);
  console.log(`  Skipped (no listing price available): ${result.skipped}`);
  for (const [reason, count] of Object.entries(skipReasons)) {
    console.log(`    - ${reason}: ${count}`);
  }
  console.log(`  Failures: ${result.failures}`);
  console.log('');
  console.log('Result:');
  console.log(`  Total Coverage: ${covered}/${result.totalListedIPOs} (${pct(covered)}%)`);
  console.log(bar + '\n');
}

/**
 * CLI entry point
 */
async function main() {
  try {
    await updateListingPerformance();
    process.exit(0);
  } catch (error) {
    logger.error(
      { errorChain: describeDbCause(error).chain },
      'Listing performance updater failed'
    );
    process.exit(1);
  }
}

// Run CLI if executed directly
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
