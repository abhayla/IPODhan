/**
 * `ipo_details.exchanges` must equal `ipos.listing_exchanges` (spec row 41). The database column once had
 * DEFAULT ARRAY['NSE','BSE'], so any insert that left it out claimed both boards with no source behind it.
 * A two-board value is therefore wrong when the row's own listing exchanges disagree, unless an admin typed it,
 * or a mainboard row carries a source for it (OD-129: a document may state a board the lists do not show yet).
 */
export interface DetailsExchangesRow {
  segment: string | null;
  /** `ipos.listing_exchanges`. */
  listing: readonly string[] | null;
  /** `ipo_details.exchanges`. */
  details: readonly string[] | null;
  /** Source of `ipo_details.exchanges`, null when untracked. */
  detailsSource: string | null;
}

export type DetailsExchangesDecision = { action: 'KEEP' } | { action: 'SET'; value: string[] | null };

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

export function decideDetailsExchanges(row: DetailsExchangesRow): DetailsExchangesDecision {
  const details = row.details ?? [];
  const listing = row.listing ?? [];
  if (!sameSet(details, ['NSE', 'BSE']) || sameSet(details, listing)) return { action: 'KEEP' };
  if (row.detailsSource === 'ADMIN') return { action: 'KEEP' };
  if (row.detailsSource && row.segment !== 'SME') return { action: 'KEEP' };
  return { action: 'SET', value: listing.length > 0 ? [...listing] : null };
}
