import { computeBidTiers } from './bid-tiers';
import type { IndividualCategory } from '@ipodhan/shared/utils/retail-min-lots';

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

/** What the reservation table shows; `on` is the ENABLE_IPO_MAX_APPLICANTS switch. */
export function shownRetailMaxAllottees(
  stored: number | null | undefined,
  inputs: MaxRetailApplicantsInput,
  on: boolean
): number | null {
  if (stored != null || !on) return stored ?? null;
  return maxRetailApplicants(inputs);
}

export interface NiiApplicantsInput {
  niiShares: number | null | undefined;
  /** ipo_reservation rows; only SNII and BNII are read. */
  rows: ReadonlyArray<{ category: string; shares: number | null }>;
  lotSize: number | null | undefined;
  capPrice: number | null | undefined;
  minRetailLots: number | null | undefined;
  category: IndividualCategory;
}

/**
 * The most applicants who can be allotted in the two non-institutional parts. Both are divided by the
 * smallest NII application: "allotment to each Non-Institutional Bidder shall not be less than the minimum
 * application size" (the larger part has no higher minimum). Shown only when the parts held are exactly one
 * third and two thirds of the NII count; a third is never derived, as the document rounds it to lots.
 */
export function maxNiiApplicants(i: NiiApplicantsInput): { small: number; big: number } | null {
  if (!i.niiShares || !i.lotSize || !i.capPrice || !i.minRetailLots || i.category === 'unknown') return null;
  const small = i.rows.find((r) => r.category === 'SNII')?.shares;
  const big = i.rows.find((r) => r.category === 'BNII')?.shares;
  if (!small || !big || small + big !== i.niiShares || Math.abs(big - 2 * small) > 2) return null;
  const tiers = computeBidTiers(i.lotSize, i.capPrice, i.minRetailLots, i.category);
  if (!tiers) return null;
  const application = tiers.sNii.min.lots * i.lotSize;
  const result = { small: Math.floor(small / application), big: Math.floor(big / application) };
  return result.small >= 1 && result.big >= 1 ? result : null;
}
