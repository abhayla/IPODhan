/**
 * OD-388: when the scraper may set a withdrawn status by itself, and when it takes one back. Chittorgarh never acts
 * alone: the listing date must have passed and both exchange lists, read in the same run, must not hold the issue.
 */
import type { ListingExistenceVerdict } from './listing-existence-verdict.js';

/** `field_sources.data_lineage.method` of a status this rule wrote. Only such a row is ever lifted by it. */
export const AUTO_WITHDRAWAL_METHOD = 'cg-auto-withdrawal';

export interface AutoWithdrawalFacts {
  /** `readChittorgarhWithdrawn` of the IPO's own page. */
  pageWithdrawn: boolean | null;
  listingDate: string | null;
  /** IST calendar day. */
  today: string;
  /** A price, an exchange-stated date or an exchange record (`hasListingEvidence`). */
  hasListingEvidence: boolean;
  /** Both lists read with a normal row count. */
  nseUp: boolean;
  bseUp: boolean;
  verdict: ListingExistenceVerdict;
}

/** Why the facts do not yet ask the page; null when everything but the page holds. */
export function withdrawalBlocker(f: Omit<AutoWithdrawalFacts, 'pageWithdrawn'>): string | null {
  if (!f.listingDate || f.listingDate >= f.today) return 'the listing date has not passed';
  if (f.hasListingEvidence) return 'an exchange record of the listing exists';
  if (!f.nseUp || !f.bseUp) return 'an exchange list was not read';
  if (f.verdict !== 'NOT_FOUND_ON_NSE_OR_BSE') return `the exchange lists do not answer not found (${f.verdict})`;
  return null;
}

export function mayWithdraw(f: AutoWithdrawalFacts): boolean {
  return f.pageWithdrawn === true && withdrawalBlocker(f) === null;
}

/** An automatic withdrawal is taken back when an exchange list holds the issue. */
export function mayLiftWithdrawal(statusMethod: string | null | undefined, verdict: ListingExistenceVerdict): boolean {
  return statusMethod === AUTO_WITHDRAWAL_METHOD && verdict === 'FOUND_ON_EXCHANGE';
}
