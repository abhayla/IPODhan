/**
 * Price-job stall monitor (row E-price-job-stall-alert, OD-246): the 15-minute post-listing price job is the
 * only writer of `listing_performance.current_price_{nse,bse}` and their as-of columns, and a reader serves
 * no quote without a fresh as-of. When the job stops, quotes go blank with no error anywhere; this pages the
 * owner first.
 *
 * Stalled = during market hours on a trading day (the job's own window and holiday rule), once the job has had
 * one full stale limit to write since the open, no LISTED IPO inside the 90-day window carries an as-of newer
 * than PRICE_JOB_STALL_LIMIT_MS. The window and the open time come from the job's own exports, so the check
 * and the job cannot drift apart. No candidates in the window means nothing to price, so no alert.
 */
import { and, eq, gt, isNull, lte, max, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from '@ipodhan/shared/db/schema';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import {
  isPriceJobWindowIST,
  istDateDaysBefore,
  POST_LISTING_WINDOW_DAYS,
  PRICE_JOB_OPEN_IST_MINUTES,
} from '../scheduler/post-listing-price.js';
import { defaultHolidayLookup, type HolidayLookup } from './document-cycle-calendar-gate.js';
import { notifyOwner } from './owner-notify.js';
import logger from '../utils/logger.js';

/** Three missed 15-minute runs. */
export const PRICE_JOB_STALL_LIMIT_MS = 45 * 60_000;
const IST_OFFSET_MS = 330 * 60_000;

export interface PriceJobStallInput {
  now: Date;
  isTradingDay: boolean;
  /** LISTED rows in the 90-day window (the job's candidates). */
  candidateCount: number;
  /** Newest NSE/BSE as-of over those rows, null when none carries one. */
  newestAsOf: Date | null;
}

export interface PriceJobStallVerdict {
  stalled: boolean;
  reason: 'stalled' | 'ok' | 'outside-market-hours' | 'holiday' | 'grace-after-open' | 'no-candidates';
  ageMs: number | null;
}

/** Pure: shared by the monitor and its tests; no I/O. */
export function decidePriceJobStall(input: PriceJobStallInput): PriceJobStallVerdict {
  const { now, isTradingDay, candidateCount, newestAsOf } = input;
  if (!isPriceJobWindowIST(now)) return { stalled: false, reason: 'outside-market-hours', ageMs: null };
  if (!isTradingDay) return { stalled: false, reason: 'holiday', ageMs: null };
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const minutesIntoDay = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  // Before open + limit the newest as-of is legitimately yesterday's close.
  if (minutesIntoDay < PRICE_JOB_OPEN_IST_MINUTES + PRICE_JOB_STALL_LIMIT_MS / 60_000) {
    return { stalled: false, reason: 'grace-after-open', ageMs: null };
  }
  if (candidateCount === 0) return { stalled: false, reason: 'no-candidates', ageMs: null };
  const ageMs = newestAsOf ? now.getTime() - newestAsOf.getTime() : null;
  if (ageMs === null || ageMs > PRICE_JOB_STALL_LIMIT_MS) return { stalled: true, reason: 'stalled', ageMs };
  return { stalled: false, reason: 'ok', ageMs };
}

async function readCandidateAsOf(db: NodePgDatabase<typeof schema>, now: Date) {
  const ipos = schema.ipos;
  const lp = schema.listingPerformance;
  const today = istDayIso(now);
  const from = istDateDaysBefore(now, POST_LISTING_WINDOW_DAYS);
  const [row] = await db
    .select({
      candidateCount: sql<number>`count(${ipos.id})::int`,
      newestNse: max(lp.currentPriceNseAsOf),
      newestBse: max(lp.currentPriceBseAsOf),
    })
    .from(ipos)
    .leftJoin(lp, eq(lp.ipoId, ipos.id))
    .where(and(eq(ipos.status, 'LISTED'), gt(ipos.listingDate, from), lte(ipos.listingDate, today), isNull(ipos.hiddenAt)));
  // The columns are naive UTC timestamps; the driver mapping returns Dates, so no text parsing is needed.
  const stamps = [row?.newestNse, row?.newestBse].filter((d): d is Date => d instanceof Date && !Number.isNaN(d.getTime()));
  const newestAsOf = stamps.length === 0 ? null : new Date(Math.max(...stamps.map((d) => d.getTime())));
  return { candidateCount: row?.candidateCount ?? 0, newestAsOf };
}

/**
 * Read, decide, page. A holiday-lookup failure is treated as a trading day (fail open: a lookup outage must
 * not hide a stalled job, and the page body says what was read). Never throws into the watchdog's other checks
 * beyond what the caller catches.
 */
export async function checkPriceJobStall(
  db: NodePgDatabase<typeof schema>,
  now: Date,
  holidays: HolidayLookup = defaultHolidayLookup
): Promise<PriceJobStallVerdict> {
  if (!isPriceJobWindowIST(now)) return { stalled: false, reason: 'outside-market-hours', ageMs: null };
  let isTradingDay = true;
  try {
    isTradingDay = !(await holidays.isHoliday(istDayIso(now)));
  } catch (error) {
    logger.warn({ error: error instanceof Error ? error.message : String(error) }, 'Price-job stall check: holiday lookup failed, treating today as a trading day');
  }
  const { candidateCount, newestAsOf } = await readCandidateAsOf(db, now);
  const verdict = decidePriceJobStall({ now, isTradingDay, candidateCount, newestAsOf });
  if (verdict.stalled) {
    const age = verdict.ageMs === null ? 'no as-of is stored on any of them' : `the newest as-of is ${Math.round(verdict.ageMs / 60_000)} min old`;
    notifyOwner('P1', 'Post-listing price job stalled: current prices will go blank', {
      body: `${candidateCount} listed IPOs are in the ${POST_LISTING_WINDOW_DAYS}-day window and ${age} (limit ${PRICE_JOB_STALL_LIMIT_MS / 60_000} min, market hours IST). Check the --job=price wake and the scraper:live lock.`,
      type: 'price-job-stall',
      // One page per IST hour, not one per watchdog cycle.
      dedupeKey: `price-job-stall:${new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 13)}`,
    });
    logger.error({ candidateCount, ageMs: verdict.ageMs }, 'Post-listing price job stalled');
  }
  return verdict;
}
