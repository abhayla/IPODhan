import type { CgIssueStructure } from '../scrapers/chittorgarh-detail-issue-structure.js';

/**
 * A stored fresh/OFS pair that leaves out the market maker's part, proven by the issue's own page record: that record
 * states the whole fresh issue, the whole offer for sale and the market maker's shares. Proven only when the two legs
 * make the page's issue, that issue is the stored issue size, and exactly one stored leg is short by the market maker
 * part while the other matches. Null means not proven; the caller keeps its blank-or-nothing rule.
 */
export function proveReservedPartPair(i: {
  page: Pick<CgIssueStructure, 'totalShares' | 'freshShares' | 'ofsShares' | 'marketMakerShares' | 'price'>;
  issueSize: string | null | undefined;
  stored: { fresh: string | null | undefined; ofs: string | null | undefined };
}): { freshIssue: string; ofsIssue: string; marketMakerShares: number; price: number } | null {
  const { totalShares, freshShares, ofsShares, marketMakerShares, price } = i.page;
  if (!totalShares || freshShares === null || ofsShares === null || !marketMakerShares || !price) return null;
  const size = Number(i.issueSize), fresh = Number(i.stored.fresh ?? NaN), ofs = Number(i.stored.ofs ?? NaN);
  // Half a percent, far below any market maker part (about 5% of an issue).
  const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(b * 0.005, 60_000);
  if (!(size > 0) || !near(totalShares * price, size)) return null;
  const wholeFresh = freshShares * price, wholeOfs = ofsShares * price, reserved = marketMakerShares * price;
  const freshShort = near(fresh, wholeFresh - reserved) && near(ofs, wholeOfs);
  const ofsShort = near(ofs, wholeOfs - reserved) && near(fresh, wholeFresh);
  if (freshShort === ofsShort) return null;
  return { freshIssue: String(Math.round(wholeFresh)), ofsIssue: String(Math.round(wholeOfs)), marketMakerShares, price };
}
