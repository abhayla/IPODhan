/**
 * Listing price = the exchange's opening price on listing day. `listing_performance.listing_open_price` is written only
 * from an exchange daily file (or an admin), so its presence is what makes the row's listing figures publishable.
 * `listing_price` alone may be an aggregator's day-1 CLOSE: it still proves the IPO listed, but no reader shows it.
 */
interface ListingDayFields {
  listingOpenPrice?: string | number | null;
  listingPrice?: unknown;
  listingClosePrice?: unknown;
  listingGainPercent?: unknown;
}

export const hasExchangeListingDay = (row: { listingOpenPrice?: string | number | null } | null | undefined): boolean =>
  Number(row?.listingOpenPrice) > 0;

/** The row as a reader may see it. */
export function servedListingDay<T extends ListingDayFields | null | undefined>(row: T): T {
  if (!row || hasExchangeListingDay(row)) return row;
  return { ...row, listingPrice: null, listingClosePrice: null, listingGainPercent: null };
}

/** A write that brings no opening price leaves the listing figures of an exchange-backed row as they are. */
export function keepExchangeListingDay<T extends ListingDayFields & { issuePrice?: unknown }>(
  stored: ListingDayFields | null | undefined,
  patch: T
): Partial<T> {
  if (!hasExchangeListingDay(stored) || patch.listingOpenPrice !== undefined) return patch;
  const { listingPrice: _price, listingGainPercent: _gain, issuePrice: _issue, ...rest } = patch;
  return rest as Partial<T>;
}
