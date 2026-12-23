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

/** The same rule as a WHERE condition on `subscriptions`, for rows already stored. */
export function notPartialBook(): SQL {
  return sql`NOT (coalesce(${subscriptions.scope}::text, '') IN ('BSE_ONLY', 'NSE_ONLY') AND EXISTS (
    SELECT 1 FROM ${ipos} WHERE ${ipos.id} = ${subscriptions.ipoId}
      AND ${ipos.segment} = 'MAINBOARD' AND ${ipos.listingExchanges} @> '["NSE","BSE"]'::jsonb))`;
}
