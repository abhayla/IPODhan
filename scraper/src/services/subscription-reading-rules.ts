/**
 * What a subscription reading may claim before it is stored (row E-sub-nii-market-maker).
 *
 * 1. A mainboard IPO on both exchanges: one exchange's book is a part of the bids, never the IPO's
 *    subscription. It is not stored, so the page shows the last both-exchange figure or nothing.
 * 2. A BSE SME book: the NII row includes the market maker's reserved shares (Neptune Holidays,
 *    23 Dec 2026: 14,27,200 offered = 10,59,200 NII + 3,68,000 market maker). The market maker comes
 *    out of NII. The total stays the exchange's own and the page says what it includes.
 *    The exchange does not say whether the market maker has bid yet (on Neptune's last day it had not
 *    at 11:04). So NII times and bid are stored only when that is known: the NII bids are below the
 *    reserved count (the market maker bids its whole portion at once, so it is not in), or bidding is
 *    over (it is in). Otherwise they are blank. bNII and sNII are blanked: which row holds the
 *    market maker is not recorded anywhere.
 *
 * 3. A row stored before rule 2 reached the server can still hold the market maker inside NII
 *    (planStoredSmeNii, row E-nii-includes-market-maker-stored).
 *
 * 4. A category 0 is stored only when the exchange reported the category (shares offered or bid for
 *    it). Otherwise it is a category that does not apply or a figure never read, and stays blank.
 */
import { isNothingRead, isPartialBook } from '@ipodhan/shared/utils/subscription-book';
import type { ScrapedSubscription } from '../utils/validators.js';

export interface SubscriptionIssueContext {
  segment: string | null;
  listingExchanges: string[] | null;
  /** Close date as `YYYY-MM-DD`; bidding ends at 17:00 IST that day. */
  closeDate: string | null;
}

export type SubscriptionScope = 'BSE_ONLY' | 'NSE_ONLY' | 'CONSOLIDATED' | null;

/** True when the reading's own time is at or after the end of bidding. */
export function isFinalReading(timestamp: string, closeDate: string | null): boolean {
  if (!closeDate) return false;
  return Date.parse(timestamp) >= Date.parse(`${closeDate}T17:00:00+05:30`);
}

export function excludeMarketMaker(reading: ScrapedSubscription, final: boolean): ScrapedSubscription {
  const reserved = reading.marketMakerShares;
  const offered = reading.niiSharesOffered;
  const bid = reading.niiSharesBid;
  const next: ScrapedSubscription = { ...reading };
  delete next.bNIISubscription;
  delete next.bNiiSharesOffered;
  delete next.bNiiSharesBid;
  delete next.sNIISubscription;
  delete next.sNiiSharesOffered;
  delete next.sNiiSharesBid;
  delete next.niiSubscription;
  delete next.niiSharesBid;

  if (!reserved || offered === undefined || offered <= reserved) {
    delete next.niiSharesOffered;
    return next;
  }
  next.niiSharesOffered = offered - reserved;

  if (bid === undefined || (bid >= reserved && !final)) return next;
  const publicBid = bid >= reserved ? bid - reserved : bid;
  next.niiSharesBid = publicBid;
  next.niiSubscription = Math.round((publicBid / (offered - reserved)) * 100) / 100;
  return next;
}

/** The stored columns of one BSE SME reading that say whether its NII still holds the market maker. */
export interface StoredSmeNii {
  timestamp: string;
  sharesOffered: number | null;
  qibSharesOffered: number | null;
  niiSharesOffered: number | null;
  niiSharesBid: number | null;
  retailSharesOffered: number | null;
  employeeSharesOffered: number | null;
  niiSubscription: string | null;
  bNIISubscription: string | null;
  sNIISubscription: string | null;
}

export interface StoredNiiColumns {
  niiSubscription: number | null;
  niiSharesOffered: number | null;
  niiSharesBid: number | null;
  bNIISubscription: null;
  bNiiSharesOffered: null;
  bNiiSharesBid: null;
  sNIISubscription: null;
  sNiiSharesOffered: null;
  sNiiSharesBid: null;
}

export type StoredNiiPlan =
  | { verdict: 'OK' }
  | { verdict: 'UNRESOLVED'; reason: string }
  | { verdict: 'RECALCULATED' | 'BLANKED'; reason: string; set: StoredNiiColumns };

const niiColumns = (nii: number | null, offered: number | null, bid: number | null): StoredNiiColumns => ({
  niiSubscription: nii,
  niiSharesOffered: offered,
  niiSharesBid: bid,
  bNIISubscription: null,
  bNiiSharesOffered: null,
  bNiiSharesBid: null,
  sNIISubscription: null,
  sNiiSharesOffered: null,
  sNiiSharesBid: null,
});

/**
 * The market maker is inside a stored NII when the categories' shares offered add up to the whole
 * issue; a row the live rule wrote adds up to the issue less the market maker. So a second run
 * changes nothing. What the share counts cannot give is blanked, never estimated.
 */
export function planStoredSmeNii(row: StoredSmeNii, context: { marketMakerShares: number | null; closeDate: string }): StoredNiiPlan {
  const figures = [row.niiSubscription, row.bNIISubscription, row.sNIISubscription, row.niiSharesBid];
  if (row.niiSharesOffered === null || row.sharesOffered === null) {
    return figures.every((v) => v === null)
      ? { verdict: 'OK' }
      : { verdict: 'BLANKED', reason: 'stored with no share counts, so the market maker cannot be taken out', set: niiColumns(null, null, null) };
  }
  const sum = (row.qibSharesOffered ?? 0) + row.niiSharesOffered + (row.retailSharesOffered ?? 0) + (row.employeeSharesOffered ?? 0);
  const gap = row.sharesOffered - sum;
  const reserved = context.marketMakerShares;
  if (gap > 0 && (!reserved || gap === reserved)) return { verdict: 'OK' };
  if (gap !== 0) return { verdict: 'UNRESOLVED', reason: `category shares offered add up to ${sum} of ${row.sharesOffered}` };
  if (!reserved || row.niiSharesOffered <= reserved) {
    return { verdict: 'BLANKED', reason: "the market maker's reserved shares are not known", set: niiColumns(null, null, null) };
  }
  const ruled = excludeMarketMaker(
    {
      ipoCompanyName: '',
      totalSubscription: 0,
      timestamp: row.timestamp,
      niiSharesOffered: row.niiSharesOffered,
      niiSharesBid: row.niiSharesBid ?? undefined,
      marketMakerShares: reserved,
    },
    isFinalReading(row.timestamp, context.closeDate)
  );
  const set = niiColumns(ruled.niiSubscription ?? null, ruled.niiSharesOffered ?? null, ruled.niiSharesBid ?? null);
  return set.niiSubscription === null
    ? { verdict: 'BLANKED', reason: 'the NII bids do not say whether the market maker had bid at that time', set }
    : { verdict: 'RECALCULATED', reason: `the market maker's ${reserved} shares taken out of NII`, set };
}

/** times key, shares-offered key, shares-bid key of every category. */
export const SUBSCRIPTION_CATEGORY_KEYS = [
  ['qibSubscription', 'qibSharesOffered', 'qibSharesBid'],
  ['niiSubscription', 'niiSharesOffered', 'niiSharesBid'],
  ['bNIISubscription', 'bNiiSharesOffered', 'bNiiSharesBid'],
  ['sNIISubscription', 'sNiiSharesOffered', 'sNiiSharesBid'],
  ['retailSubscription', 'retailSharesOffered', 'retailSharesBid'],
  ['employeeSubscription', 'employeeSharesOffered', 'employeeSharesBid'],
] as const;

type CategoryValues = Partial<Record<(typeof SUBSCRIPTION_CATEGORY_KEYS)[number][number], unknown>>;

/** True for a stored or read 0 that no share count backs. Shared with the stored-row repair. */
export function isUnstatedZero(times: unknown, offered: unknown, bid: unknown): boolean {
  if (times === null || times === undefined || times === '') return false;
  return Number(times) === 0 && !(Number(offered) > 0) && !(Number(bid) > 0);
}

export function dropUnstatedZeroCategories<T extends CategoryValues>(reading: T): T {
  const next: CategoryValues = { ...reading };
  for (const [times, offered, bid] of SUBSCRIPTION_CATEGORY_KEYS) {
    if (!isUnstatedZero(next[times], next[offered], next[bid])) continue;
    delete next[times];
    delete next[offered];
    delete next[bid];
  }
  return next as T;
}

export function applySubscriptionReadingRules(
  reading: ScrapedSubscription,
  scope: SubscriptionScope,
  context: SubscriptionIssueContext
): { store: ScrapedSubscription } | { refused: 'ONE_EXCHANGE_OF_TWO' | 'NOTHING_READ' } {
  if (isNothingRead(reading)) return { refused: 'NOTHING_READ' };
  reading = dropUnstatedZeroCategories(reading);
  if (isPartialBook(context, scope)) return { refused: 'ONE_EXCHANGE_OF_TWO' };
  if (context.segment === 'SME' && scope === 'BSE_ONLY' && reading.niiSubscription !== undefined) {
    return { store: excludeMarketMaker(reading, isFinalReading(reading.timestamp, context.closeDate)) };
  }
  return { store: reading };
}
