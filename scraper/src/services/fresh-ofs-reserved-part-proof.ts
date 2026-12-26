import type { CgIssueStructure } from '../scrapers/chittorgarh-detail-issue-structure.js';

/**
 * OD-366: a stored fresh/OFS pair that leaves out the market maker's part, proven by the issue's own page record: that record
 * states the whole fresh issue, the whole offer for sale and the market maker's shares. Proven only when the two legs
 * add up to the stored issue size and exactly one stored leg is short by the market maker part while the other matches. Null means not proven; the caller keeps its blank-or-nothing rule.
 */
export function proveReservedPartPair(i: {
  page: Pick<CgIssueStructure, 'totalShares' | 'freshShares' | 'ofsShares' | 'marketMakerShares' | 'price'>;
  issueSize: string | null | undefined;
  stored: { fresh: string | null | undefined; ofs: string | null | undefined };
}): { freshIssue: string; ofsIssue: string; marketMakerShares: number; price: number } | null {
  const { totalShares, freshShares, ofsShares, marketMakerShares, price } = i.page;
  if (!totalShares || freshShares === null || ofsShares === null || !marketMakerShares || !price) return null;
  const size = Number(i.issueSize), fresh = Number(i.stored.fresh ?? NaN), ofs = Number(i.stored.ofs ?? NaN);
  // OD-366: all three must hold within Rs 0.01 crore, or the row is refused.
  const near = (a: number, b: number) => Math.abs(a - b) <= 100_000;
  const wholeFresh = freshShares * price, wholeOfs = ofsShares * price, reserved = marketMakerShares * price;
  if (!(size > 0) || !near(wholeFresh + wholeOfs, size)) return null;
  const freshShort = near(wholeFresh - fresh, reserved) && near(ofs, wholeOfs);
  const ofsShort = near(wholeOfs - ofs, reserved) && near(fresh, wholeFresh);
  if (freshShort === ofsShort) return null;
  return { freshIssue: String(Math.round(wholeFresh)), ofsIssue: String(Math.round(wholeOfs)), marketMakerShares, price };
}
