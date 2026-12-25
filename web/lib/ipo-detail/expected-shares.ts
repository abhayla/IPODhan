/**
 * D105: a price-band document prints dots for the share counts that depend on the price. Where the
 * fresh issue is stated in rupees they can be worked out at the upper price, and are shown as expected,
 * never stored, so a printed count replaces them as soon as it is read.
 */
export interface ExpectedSharesInput {
  issueSize: number | null;
  freshIssue: number | null;
  offerForSale: number | null;
  upperPrice: number | null;
  marketMakerShares: number | null;
  preIssueShares: number | null;
  postIssueShares: number | null;
  /** Either makes the arithmetic wrong: discounted shares, or a fresh issue that a placement shrinks. */
  employeeDiscount: number | null;
  /** Shares reserved for employees: with no discount read, their price is unknown. */
  employeeShares: number | null;
  preIpoPlacement: boolean | null;
}

export interface ExpectedShares {
  fresh: number;
  afterIssue: number | null;
  price: number;
}

export function expectedShares(p: ExpectedSharesInput): ExpectedShares | null {
  if (p.postIssueShares || p.employeeDiscount || p.preIpoPlacement) return null;
  if (p.employeeShares && p.employeeDiscount === null) return null;
  if (!p.freshIssue || p.freshIssue <= 0 || !p.upperPrice || !p.issueSize) return null;
  // The stored rupee fresh issue leaves the market maker's part out on some SME issues. The issue size
  // says which: the parts either add up to it, or fall short by exactly that part. Otherwise, blank.
  const gap = p.issueSize - p.freshIssue - (p.offerForSale ?? 0);
  const makerRupees = (p.marketMakerShares ?? 0) * p.upperPrice;
  const complete = Math.abs(gap) <= p.issueSize * 0.001;
  const short = makerRupees > 0 && Math.abs(gap - makerRupees) <= makerRupees * 0.01;
  if (!complete && !short) return null;
  const fresh = Math.round(p.freshIssue / p.upperPrice) + (short ? (p.marketMakerShares as number) : 0);
  return { fresh, afterIssue: p.preIssueShares ? p.preIssueShares + fresh : null, price: p.upperPrice };
}

/** "about 1.15 crore", "about 41.20 lakh". */
export function aboutShares(n: number): string {
  if (n >= 1_00_00_000) return `about ${(n / 1_00_00_000).toFixed(2)} crore`;
  if (n >= 1_00_000) return `about ${(n / 1_00_000).toFixed(2)} lakh`;
  return `about ${n.toLocaleString('en-IN')}`;
}
