/**
 * A stored valuation row whose floor is the offer price, not the band's floor: a final prospectus prints
 * one price, and a read before T-308 stored it as floor and cap. The write path refuses that pair today.
 */
export function isOfferPriceStoredAsFloor(row: {
  priceFloor: unknown;
  priceCap: unknown;
  bandMin: unknown;
  bandMax: unknown;
}): boolean {
  const n = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v));
  const floor = n(row.priceFloor);
  const cap = n(row.priceCap);
  const min = n(row.bandMin);
  const max = n(row.bandMax);
  if (floor === null || cap === null || min === null || max === null) return false;
  return floor === cap && min < max && floor === max;
}
