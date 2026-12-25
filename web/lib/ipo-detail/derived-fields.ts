/**
 * E-derive-small-fields: values we work out from stored ones at read time, never stored. Each is blank when
 * an input is missing or the inputs disagree.
 */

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

/**
 * OD-364: the offer document's own "Net Offer" row, or null when it may not be shown: a corrigendum
 * can revise it, and a figure above the offer less the reservations we hold is from an older offer size.
 */
export function shownPrintedNetOffer(i: {
  stored: number | null | undefined;
  documents: ReadonlyArray<{ type: string; url?: string | null }> | null | undefined;
  issueShares?: number | null;
  marketMaker?: number | null;
  employee?: number | null;
}): number | null {
  if (i.stored === null || i.stored === undefined) return null;
  if ((i.documents ?? []).some((d) => d.type === 'CORRIGENDUM' || /corrigend/i.test(d.url ?? ''))) return null;
  if (i.issueShares && i.stored > i.issueShares - (i.marketMaker ?? 0) - (i.employee ?? 0)) return null;
  return i.stored;
}
