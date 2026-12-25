/**
 * E-derive-small-fields: values we work out from stored ones at read time, never stored. Each is blank when
 * an input is missing or the inputs disagree.
 */

/** Net offer only: on for staging, off for production (D94). The UPI cut-off rule is shown everywhere (OD-315). */
export const derivedFieldsOn = (env: Record<string, string | undefined> = process.env): boolean => env.DEPLOY_SLOT === 'staging';

export interface NetOfferInput {
  segment: string | null;
  issueShares: number | null;
  issueSizeInr: number | null;
  capPrice: number | null;
  qib: number | null;
  nii: number | null;
  retail: number | null;
  anchor: number | null;
  employee: number | null;
  marketMaker: number | null;
}

/** A few shares of rounding between categories. */
const SHARE_SLACK = 10;
const SIZE_SLACK = 0.01;

/**
 * The issue less the shares reserved for the market maker and employees. Stated only when the public
 * categories make exactly that: a reservation we do not hold then leaves it blank.
 */
export function netOfferShares(i: NetOfferInput): number | null {
  const { issueShares, issueSizeInr, capPrice, qib, nii, retail } = i;
  if (!issueShares || !issueSizeInr || !capPrice || !nii || !retail) return null;
  if (Math.abs(issueShares * capPrice - issueSizeInr) > issueSizeInr * SIZE_SLACK) return null;
  if (i.segment === 'SME' && !i.marketMaker) return null;
  const net = issueShares - (i.marketMaker ?? 0) - (i.employee ?? 0);
  // QIB is stored with the anchor portion inside it by some sources and beside it by others.
  // A fixed-price issue has no institutional category: the sum below then has to close without it.
  const categories = [(qib ?? 0) + nii + retail, (qib ?? 0) + (i.anchor ?? 0) + nii + retail];
  return categories.some((sum) => Math.abs(sum - net) <= SHARE_SLACK) ? net : null;
}

/**
 * "The document leaves the counts blank" is said only while it is true of what the reader sees: bids not yet
 * closed, a red herring the latest offer document, and no category count shown.
 */
export function netOfferBlankReasonHolds(i: {
  status: string;
  blankInFiling: boolean;
  documents: ReadonlyArray<{ type: string }> | null | undefined;
  counts: ReadonlyArray<number | null | undefined>;
}): boolean {
  const types = (i.documents ?? []).map((d) => d.type);
  return (
    i.blankInFiling &&
    (i.status === 'OPEN' || i.status === 'UPCOMING') &&
    types.includes('RHP') &&
    !types.includes('PROSPECTUS') &&
    i.counts.every((c) => c === null || c === undefined)
  );
}

/** SEBI's T+3 circular (SEBI/HO/CFD/TPD1/CIR/P/2023/140): UPI mandates are accepted up to 5 PM on the close date. */
const UPI_RULE_TEXT = '5:00 PM on the last day (SEBI rule)';

export function computedUpiCutoff(i: {
  offeringType: string | null;
  openDate: string | null;
  closeDate: string | null;
  stored: string | null;
}): string | null {
  if (i.stored || i.offeringType !== 'IPO' || !i.closeDate) return null;
  if (i.openDate && i.openDate > i.closeDate) return null;
  return UPI_RULE_TEXT;
}
