import { sql } from 'drizzle-orm';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { ipos, listingPerformance } from '@/lib/db';
import { CURRENT_QUOTE_MAX_AGE_MS, CURRENT_QUOTE_WINDOW_DAYS } from '@ipodhan/shared/utils/current-quote';

/**
 * SQL twin of `servedCurrentQuotes` (OD-246): the stored gain while a fresh exchange quote is
 * served, NULL otherwise and after the price window. The query must join `ipos`. Sorting on it orders rows by the value a reader sees.
 */
export function servedGainSql(now: Date) {
  const nowTs = now.toISOString();
  const fresh = (price: unknown, asOf: unknown) =>
    sql`(${price} > 0 AND ${asOf} IS NOT NULL AND ${asOf} <= ${nowTs}::timestamp + interval '5 minutes' AND ${asOf} >= ${nowTs}::timestamp - ${CURRENT_QUOTE_MAX_AGE_MS / 1000} * interval '1 second')`;
  return sql`(CASE WHEN ${fresh(listingPerformance.currentPriceNse, listingPerformance.currentPriceNseAsOf)} OR ${fresh(listingPerformance.currentPriceBse, listingPerformance.currentPriceBseAsOf)} THEN CASE WHEN ${ipos.listingDate} <= ${istDayIso(new Date(now.getTime() - CURRENT_QUOTE_WINDOW_DAYS * 86_400_000))}::date THEN NULL WHEN ${listingPerformance.shareActionExDate} IS NULL OR ${listingPerformance.shareActionExDate} > ${istDayIso(now)}::date THEN ${listingPerformance.currentGainPercent} END END)`;
}

/** SQL twin of `servedListingDay`: the listing gain of an exchange-backed row, NULL otherwise. */
export const servedListingGainSql = () =>
  sql`(CASE WHEN ${listingPerformance.listingOpenPrice} > 0 THEN ${listingPerformance.listingGainPercent} END)`;
