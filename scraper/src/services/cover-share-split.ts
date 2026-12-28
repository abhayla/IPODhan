/**
 * D75: an SME cover states the split as share counts (fresh, offer for sale) long before, or without, any
 * rupee amount. The counts become rupee legs only when both, at the issue price, add up to the issue size;
 * otherwise neither is stored.
 *
 * With an employee discount, shares x price is not the amount of either leg (the 0.5% sum check is too wide
 * to notice: Shriram Food is out by 0.03%), and the cover does not say which leg carries the discount. So
 * only a single-leg issue is written, as the printed issue size; with both legs nothing is computed. The
 * size the document prints wins; the stored size stands in only when it is not itself shares x price.
 */
import { FRESH_OFS_TOLERANCE } from './fresh-ofs-arithmetic.js';

export function splitFromCoverShares(p: {
  freshShares: number | null;
  ofsShares: number | null;
  price: number | null;
  issueSizeRupees: number | null;
  employeeDiscount?: number | null;
  /** The total the document itself prints, when it prints one. */
  printedTotalRupees?: number | null;
}): { freshRupees: number; ofsRupees: number } | null {
  const { freshShares, ofsShares, price, issueSizeRupees, employeeDiscount } = p;
  if (freshShares === null || ofsShares === null || !price || price <= 0) return null;
  if (!issueSizeRupees || issueSizeRupees <= 0) return null;
  const freshRupees = freshShares * price;
  const ofsRupees = ofsShares * price;
  if (Math.abs(freshRupees + ofsRupees - issueSizeRupees) / issueSizeRupees > FRESH_OFS_TOLERANCE) return null;
  if (!employeeDiscount || employeeDiscount <= 0) return { freshRupees, ofsRupees };
  if (freshShares !== 0 && ofsShares !== 0) return null;
  const computedSize = Math.abs(issueSizeRupees - (freshRupees + ofsRupees)) < 100000;
  const whole = p.printedTotalRupees || (computedSize ? null : issueSizeRupees);
  if (!whole) return null;
  return ofsShares === 0 ? { freshRupees: whole, ofsRupees: 0 } : { freshRupees: 0, ofsRupees: whole };
}
