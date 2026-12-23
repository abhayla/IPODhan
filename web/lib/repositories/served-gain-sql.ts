import { sql } from 'drizzle-orm';
import { listingPerformance } from '@/lib/db';
import { CURRENT_QUOTE_MAX_AGE_MS } from '@ipodhan/shared/utils/current-quote';

/**
 * SQL twin of `servedCurrentQuotes` (OD-246): the stored gain while a fresh exchange quote is
 * served, NULL otherwise. Sorting on it orders rows by the value a reader sees.
 */
export function servedGainSql(now: Date) {
  const nowTs = now.toISOString();
  const fresh = (price: unknown, asOf: unknown) =>
    sql`(${price} > 0 AND ${asOf} IS NOT NULL AND ${asOf} <= ${nowTs}::timestamp + interval '5 minutes' AND ${asOf} >= ${nowTs}::timestamp - ${CURRENT_QUOTE_MAX_AGE_MS / 1000} * interval '1 second')`;
  return sql`(CASE WHEN ${fresh(listingPerformance.currentPriceNse, listingPerformance.currentPriceNseAsOf)} OR ${fresh(listingPerformance.currentPriceBse, listingPerformance.currentPriceBseAsOf)} THEN ${listingPerformance.currentGainPercent} END)`;
}

/** SQL twin of `servedListingDay`: the listing gain of an exchange-backed row, NULL otherwise. */
export const servedListingGainSql = () =>
  sql`(CASE WHEN ${listingPerformance.listingOpenPrice} > 0 THEN ${listingPerformance.listingGainPercent} END)`;
