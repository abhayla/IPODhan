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

/** What happens to an individual bid above the individual limit. A fixed-price offer has no NII category: its
 * offer document has two parts, individuals at the minimum application size and everyone else. */
export function largerBidNote(fixed: boolean): string {
  return fixed
    ? 'is counted in the other applicants\u2019 part of the offer, with companies and institutions'
    : 'is counted as non-institutional (NII)';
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

/** The page states one issue size, so a split is shown as its parts only when it adds up to that size. */
export function splitMatchesIssueSize(issueSize: number | null, fresh: number | null, ofs: number | null): boolean {
  if (!issueSize || (!fresh && !ofs)) return false;
  return Math.abs((fresh ?? 0) + (ofs ?? 0) - issueSize) / issueSize <= SPLIT_SHOWN_TOLERANCE;
}

/**
 * SME parts often exclude the market maker portion. They are shown (and labelled so) only when that portion is
 * known and fresh + shares x cap price add up to the issue size. An unknown portion is never inferred from the gap.
 * Never applied to an issue with an offer for sale: there the stored parts themselves must add up (D75).
 */
export function splitExcludesMarketMaker(p: {
  segment: string | null;
  issueSize: number | null;
  fresh: number | null;
  ofs: number | null;
  marketMakerShares: number | null;
  capPrice: number | null;
}): boolean {
  if (p.segment !== 'SME' || !p.fresh || p.ofs || !p.marketMakerShares || !p.capPrice) return false;
  if (splitMatchesIssueSize(p.issueSize, p.fresh, null)) return false;
  return splitMatchesIssueSize(p.issueSize, p.fresh + p.marketMakerShares * p.capPrice, null);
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

type ShareLegs = {
  sharesAtFloor?: unknown;
  sharesAtCap?: unknown;
  freshSharesAtFloor?: unknown;
  freshSharesAtCap?: unknown;
  ofsShares?: unknown;
};

/**
 * A valuation row whose fresh or offer for sale share counts contradict the sale type the sizes prove is
 * not shown: which figure is wrong is unknown here, so both legs are blank (E-ofs-labelled-fresh).
 */
export function shareSplitForSale<T extends ShareLegs>(row: T, sale: SaleType | null): T {
  const held = (...values: unknown[]) => values.some((v) => Number(v) > 0);
  const contradicts =
    (sale === 'Offer for sale only' &&
      held(row.sharesAtFloor, row.sharesAtCap, row.freshSharesAtFloor, row.freshSharesAtCap)) ||
    (sale === 'Fresh capital only' && held(row.ofsShares));
  if (!contradicts) return row;
  return { ...row, sharesAtFloor: null, sharesAtCap: null, freshSharesAtFloor: null, freshSharesAtCap: null, ofsShares: null };
}
