// Pure: the score reads it, and the score is part of a client bundle, so no repository may be imported here.
type PrintedRow = {
  pricingEvent: string;
  mcapAtFloor?: unknown;
  mcapAtCap?: unknown;
  peAtFloor?: unknown;
  peAtCap?: unknown;
};

/**
 * The prospectus supersedes the price band advert, figure by figure: an offer document that prints
 * only share counts must not hide the advert's market cap and P/E from the cross-check (OD-284).
 */
export function printedValuation<T extends PrintedRow>(
  rows: readonly T[]
): (T & { mcapFrom: string; peFrom: string }) | null {
  const ordered = ['PROSPECTUS', 'PRICE_BAND_AD'].flatMap((e) => rows.filter((v) => v.pricingEvent === e));
  if (ordered.length === 0) return null;
  const mcap = ordered.find((v) => v.mcapAtCap != null) ?? ordered[0];
  const pe = ordered.find((v) => v.peAtCap != null) ?? ordered[0];
  return {
    ...ordered[0],
    mcapAtFloor: mcap.mcapAtFloor,
    mcapAtCap: mcap.mcapAtCap,
    peAtFloor: pe.peAtFloor,
    peAtCap: pe.peAtCap,
    // The page's caption names the document of each figure (E-mcap-caption).
    mcapFrom: mcap.pricingEvent,
    peFrom: pe.pricingEvent,
  };
}
