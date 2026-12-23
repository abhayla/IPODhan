/**
 * A mainboard issue listed on NSE and BSE takes bids in two books. One book alone is not the
 * IPO's subscription: the writer does not store it and no reader-facing query returns it.
 * An SME issue has one exchange, so its single book is the whole book.
 */
import { sql, type SQL } from 'drizzle-orm';
import { ipos, subscriptions } from '../db/schema';

export function isPartialBook(
  issue: { segment: string | null; listingExchanges: string[] | null },
  scope: string | null | undefined
): boolean {
  const exchanges = issue.listingExchanges ?? [];
  return (
    issue.segment === 'MAINBOARD' &&
    exchanges.includes('NSE') &&
    exchanges.includes('BSE') &&
    (scope === 'BSE_ONLY' || scope === 'NSE_ONLY')
  );
}

/**
 * A total of zero with no shares bid is not a figure: BSE's bid table answers all zeros for
 * fixed-price SME issues that have bids (Meta Tech Ventures read 0.00x and closed over 60x).
 */
export function isNothingRead(reading: { totalSubscription?: unknown; totalSharesBid?: unknown }): boolean {
  return Number(reading.totalSubscription) === 0 && !(Number(reading.totalSharesBid) > 0);
}

/** Both rules as a WHERE condition on `subscriptions`, for rows already stored. */
export function readerVisibleSubscription(): SQL {
  return sql`NOT (coalesce(${subscriptions.totalSubscription}, -1) = 0 AND coalesce(${subscriptions.totalSharesBid}, 0) = 0)
    AND NOT (coalesce(${subscriptions.scope}::text, '') IN ('BSE_ONLY', 'NSE_ONLY') AND EXISTS (
    SELECT 1 FROM ${ipos} WHERE ${ipos.id} = ${subscriptions.ipoId}
      AND ${ipos.segment} = 'MAINBOARD' AND ${ipos.listingExchanges} @> '["NSE","BSE"]'::jsonb))`;
}
