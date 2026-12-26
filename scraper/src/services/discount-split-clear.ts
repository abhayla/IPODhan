/**
 * Row E-discount-known-late. A fresh or offer for sale amount worked out as shares x price is wrong once
 * the offer turns out to have an employee discount, and unproven while an employee portion's discount is
 * not announced. A later read blanks an amount recorded as worked out that way, unless it wrote the figure itself.
 */
export type SplitLeg = 'freshIssue' | 'ofsIssue';
const LEGS: ReadonlyArray<SplitLeg> = ['freshIssue', 'ofsIssue'];

/**
 * Whether the discount makes shares x price untrustworthy: a discount is known, or the offer has an
 * employee portion and nothing has said yet what its discount is (a red herring prints it as [●]).
 */
export function sharesTimesPriceUnproven(discount: number | null, employeePortion: boolean): boolean {
  return discount === null ? employeePortion : discount > 0;
}

/**
 * The legs to blank. Only an amount recorded as worked out when it was written: a printed amount can equal
 * shares x price to the rupee. A zero partner of such a leg goes with it (F-51).
 */
export function legsToBlank(
  stored: Readonly<Record<SplitLeg, number | null>>,
  marked: ReadonlySet<SplitLeg>
): SplitLeg[] {
  if (marked.size === 0) return [];
  return LEGS.filter((leg) => stored[leg] !== null && (marked.has(leg) || stored[leg] === 0));
}

export interface DiscountedSplitRead {
  ipoId: string;
  documentDiscount: number | null;
  documentEmployeePortion: boolean;
  /** ipo_details columns this read wrote. */
  written: ReadonlySet<string>;
}
