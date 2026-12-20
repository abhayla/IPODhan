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
