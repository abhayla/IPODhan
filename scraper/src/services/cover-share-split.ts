/**
 * D75: an SME cover states the split as share counts (fresh, offer for sale) long before, or without, any
 * rupee amount. The counts become rupee legs only when both, at the issue price, add up to the issue size;
 * otherwise neither is stored.
 */
import { FRESH_OFS_TOLERANCE } from './fresh-ofs-arithmetic.js';

export function splitFromCoverShares(p: {
  freshShares: number | null;
  ofsShares: number | null;
  price: number | null;
  issueSizeRupees: number | null;
}): { freshRupees: number; ofsRupees: number } | null {
  const { freshShares, ofsShares, price, issueSizeRupees } = p;
  if (freshShares === null || ofsShares === null || !price || price <= 0) return null;
  if (!issueSizeRupees || issueSizeRupees <= 0) return null;
  const freshRupees = freshShares * price;
  const ofsRupees = ofsShares * price;
  if (Math.abs(freshRupees + ofsRupees - issueSizeRupees) / issueSizeRupees > FRESH_OFS_TOLERANCE) return null;
  return { freshRupees, ofsRupees };
}
