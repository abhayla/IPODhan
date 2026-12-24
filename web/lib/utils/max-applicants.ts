/**
 * The most retail applicants who can be allotted: the rule every offer document prints ("computed by
 * dividing the total number of Equity Shares available for Allotment to RIIs by the minimum Bid Lot").
 * The documents print the rule and not the number, so it is computed when the page is read, never stored.
 */
export interface MaxRetailApplicantsInput {
  retailShares: number | null | undefined;
  lotSize: number | null | undefined;
  /** Lots in the smallest retail application (retailMinLots in @ipodhan/shared); null when not verified. */
  minRetailLots: number | null | undefined;
}

export function maxRetailApplicants({ retailShares, lotSize, minRetailLots }: MaxRetailApplicantsInput): number | null {
  if (!retailShares || !lotSize || !minRetailLots) return null;
  const applicants = Math.floor(retailShares / (lotSize * minRetailLots));
  return applicants >= 1 ? applicants : null;
}

/** What the reservation table shows; `flag` is ENABLE_IPO_MAX_APPLICANTS (off unless "true"). */
export function shownRetailMaxAllottees(
  stored: number | null | undefined,
  inputs: MaxRetailApplicantsInput,
  flag: string | undefined
): number | null {
  if (stored != null || flag !== 'true') return stored ?? null;
  return maxRetailApplicants(inputs);
}
