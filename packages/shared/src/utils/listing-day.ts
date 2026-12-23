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

/** Gain of the listing price over the issue price, 2 decimals; null when it is not a believable figure. */
export function listingGain(open: number, issuePrice: number): number | null {
  const gain = Math.round(((open - issuePrice) / issuePrice) * 10000) / 100;
  return gain >= -95 && gain <= 900 ? gain : null;
}

/** The row as a reader may see it. */
export function servedListingDay<T extends ListingDayFields | null | undefined>(row: T): T {
  if (!row || hasExchangeListingDay(row)) return row;
  return { ...row, listingPrice: null, listingClosePrice: null, listingGainPercent: null };
}

/**
 * A write that brings no opening price leaves the listing figures of an exchange-backed row as they are. The one
 * exception: a row whose gain is still blank takes a later issue price, and the gain is worked from its stored open.
 */
export function keepExchangeListingDay<T extends ListingDayFields & { issuePrice?: unknown }>(
  stored: ListingDayFields | null | undefined,
  patch: T
): Partial<T> {
  if (!hasExchangeListingDay(stored) || patch.listingOpenPrice !== undefined) return patch;
  const { listingPrice: _price, listingGainPercent: _gain, issuePrice, ...rest } = patch;
  const issue = Number(issuePrice);
  if (stored!.listingGainPercent != null || !(issue > 0)) return rest as Partial<T>;
  const gain = listingGain(Number(stored!.listingOpenPrice), issue);
  return (gain === null ? rest : { ...rest, issuePrice: issue, listingGainPercent: gain.toFixed(2) }) as Partial<T>;
}

/**
 * The listing price is the opening price, so a figure an admin types is both, and the gain beside it is worked from
 * it. An emptied price blanks all three.
 */
export function adminListingFigures(price: string | number | null | undefined, issuePrice: string | number | null | undefined) {
  const open = Number(price);
  if (!(open > 0)) return { listingPrice: null, listingOpenPrice: null, listingGainPercent: null };
  const issue = Number(issuePrice);
  const gain = issue > 0 ? listingGain(open, issue) : null;
  return { listingPrice: open, listingOpenPrice: open.toFixed(2), listingGainPercent: gain === null ? null : gain.toFixed(2) };
}
