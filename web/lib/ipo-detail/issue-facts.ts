/** Pure rules for the "IPO details" and "Issue / Size and structure" blocks, so the wording has one home. */

export function isFixedPriceIssue(
  issueType: string | null,
  priceMin: number | null,
  priceMax: number | null
): boolean {
  if (issueType) return issueType.toUpperCase().replace(/[\s-]+/g, '_') === 'FIXED_PRICE';
  return priceMin !== null && priceMax !== null && priceMin > 0 && priceMin === priceMax;
}

/** "Issue price" for a fixed-price issue, "Price band" otherwise. Never "Price band" for a single price. */
export function priceLabel(fixed: boolean): 'Issue price' | 'Price band' {
  return fixed ? 'Issue price' : 'Price band';
}

export type SaleType = 'Fresh capital only' | 'Offer for sale only' | 'Fresh capital and offer for sale';

/** Sale type is claimed only when the sizes prove it; an unknown split returns null (row hidden). */
export function saleType(
  issueSize: number | null,
  fresh: number | null,
  ofs: number | null
): SaleType | null {
  if (fresh && ofs) return 'Fresh capital and offer for sale';
  if (fresh && issueSize && Math.abs(fresh - issueSize) / issueSize < 0.005) return 'Fresh capital only';
  if (ofs && issueSize && Math.abs(ofs - issueSize) / issueSize < 0.005) return 'Offer for sale only';
  return null;
}

/** How far fresh + offer for sale may sit from the issue size and still be shown beside it. */
export const SPLIT_SHOWN_TOLERANCE = 0.005;

/**
 * The page states one issue size. A split that does not add up to it (the stored parts exclude the market maker
 * portion on most SME issues) is not shown, so a reader never sees two sizes.
 */
export function splitMatchesIssueSize(issueSize: number | null, fresh: number | null, ofs: number | null): boolean {
  if (!issueSize || (!fresh && !ofs)) return false;
  return Math.abs((fresh ?? 0) + (ofs ?? 0) - issueSize) / issueSize <= SPLIT_SHOWN_TOLERANCE;
}

export function issueTypeLabel(issueType: string | null): string | null {
  if (!issueType) return null;
  const t = issueType.replace(/_/g, ' ').toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** "NSE SME", "BSE SME" or "NSE + BSE" from the stored exchanges and the segment. */
export function listingAtLabel(exchanges: string[] | null | undefined, segment: string | null): string | null {
  const list = (exchanges ?? []).map((e) => e.trim().toUpperCase()).filter(Boolean);
  if (list.length === 0) return null;
  return segment === 'SME' ? list.map((e) => `${e} SME`).join(' + ') : list.join(' + ');
}
