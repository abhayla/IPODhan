/**
 * E-fill-offer-fields / E-fill-subscription-closed (D94): what the Chittorgarh page may write for one IPO. Pure.
 * Blanks only; a value this job wrote follows the page; anything another writer left is kept.
 */
import type { CgOfferFacts } from '../scrapers/chittorgarh-detail-offer.js';
import type { ScrapedSubscription } from '../utils/validators.js';
import { compareNameLists } from './promoter-list-rule.js';
import { cannotBeName } from '@ipodhan/shared/utils/name-check';
import { promotersProven, type FilingPages } from './chittorgarh-filing-proof.js';

export interface StoredOffer {
  employeeDiscount: string | number | null;
  promoters: string[];
  priceUpper: number | null;
  /** A document or another read added something to a promoter row, or printed the list. */
  promotersDocumented?: boolean;
  /** The value this job wrote last, per field (promoters: names joined by "; "). */
  marks: Partial<Record<'employeeDiscount' | 'promoters', string>>;
}

export interface OfferPlan {
  employeeDiscount?: number;
  promoters?: string[];
  /** Stored names the page's list does not contain: reported, never replaced. */
  promotersDiffer?: true;
}

export const joinNames = (names: readonly string[]): string => [...names].sort().join('; ');

/**
 * D103/D104: promoter names are written only when the filing's cover gives exactly that list (2 of 2 unproven cases
 * were wrong). Without filing text nothing is proven.
 */
export function planOfferFill(page: CgOfferFacts, stored: StoredOffer, filingPages: FilingPages = []): OfferPlan {
  const proven = (names: readonly string[]) => promotersProven(filingPages, names);
  const pageProven = proven(page.promoters) && !page.promoters.some(cannotBeName);
  const plan: OfferPlan = {};
  const { marks } = stored;
  const discount = page.employeeDiscount;
  if (discount !== null && (stored.priceUpper === null || discount < stored.priceUpper * 0.2)) {
    const held = stored.employeeDiscount;
    const mine = held !== null && marks.employeeDiscount !== undefined && Number(held) === Number(marks.employeeDiscount);
    if (held === null || (mine && Number(held) !== discount)) plan.employeeDiscount = discount;
  }
  // D103: the list this job wrote earlier is taken back while it is still only this job's.
  if (!pageProven && stored.promoters.length > 0 && !stored.promotersDocumented && joinNames(stored.promoters) === marks.promoters && !proven(stored.promoters)) {
    plan.promoters = [];
  }
  if (pageProven) {
    const held = joinNames(stored.promoters);
    const mine = held === marks.promoters && held !== joinNames(page.promoters);
    const verdict = stored.promoters.length === 0 ? 'completes' : compareNameLists(stored.promoters, page.promoters);
    if (verdict === 'completes' || mine) plan.promoters = page.promoters;
    else if (verdict === 'differs') plan.promotersDiffer = true;
  }
  return plan;
}

/** The exchange pass reads for two days after the close (OD-176); the exchange goes first. */
export const EXCHANGE_FIRST_DAYS = 2;

export interface StoredSubscription {
  closeDate: string;
  today: string;
  /** Any snapshot from an exchange: after one, a Chittorgarh figure is never stored (OD-268). */
  exchangeReading: boolean;
  latest: { total: number | null; hasShares: boolean } | null;
}

export function planFinalSubscription(page: ScrapedSubscription, s: StoredSubscription): { write: boolean; reason?: string } {
  const no = (reason: string) => ({ write: false, reason });
  const days = (Date.parse(s.today) - Date.parse(s.closeDate)) / 86_400_000;
  if (!(days > EXCHANGE_FIRST_DAYS)) return no('the exchange pass is still reading');
  if (Date.parse(page.timestamp as string) < Date.parse(`${s.closeDate}T17:00:00+05:30`)) return no('the page bid book is from before bidding closed');
  if (s.exchangeReading) return no('an exchange reading exists');
  if (s.latest?.hasShares) return no('share counts already stored');
  const total = s.latest?.total ?? null;
  if (total !== null && Math.abs(page.totalSubscription - total) > Math.max(0.01, total * 0.005) + 1e-9) {
    return no(`stored total ${total}, page ${page.totalSubscription}`);
  }
  return { write: true };
}
