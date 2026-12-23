/** Before and after counts of the listing-price repair: what a reader saw, and what a reader sees once it has run. */
import type { ListingDayCandidate, ListingDayPrice } from '../../src/scrapers/listing-day-price-step.js';

export function listingDayCounts(rows: ListingDayCandidate[], planned: ReadonlyArray<{ row: ListingDayCandidate; price: ListingDayPrice }>) {
  const shownBefore = rows.filter((r) => Number(r.storedListingPrice) > 0);
  const written = new Set(planned.map((p) => p.row.id));
  const priced = planned.filter((p) => Number(p.row.storedListingPrice) > 0);
  const issueSide = (price: number, issue: number | null) => (issue ? Math.sign(price - issue) : 0);
  return {
    shownBefore: shownBefore.length,
    shownAfter: rows.filter((r) => written.has(r.id) || Number(r.storedOpen) > 0).length,
    changed: priced.filter((p) => Math.abs(Number(p.row.storedListingPrice) - p.price.open) >= 0.005).length,
    gainChangedSide: priced.filter((p) => issueSide(Number(p.row.storedListingPrice), p.row.issuePrice) !== issueSide(p.price.open, p.row.issuePrice)).length,
    newlyPriced: planned.length - priced.length,
    blankedForNoExchangeRow: shownBefore.filter((r) => !written.has(r.id) && !(Number(r.storedOpen) > 0)).length,
    isinFilled: planned.filter((p) => !p.row.isin).length,
  };
}
