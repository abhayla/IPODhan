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

export function applySubscriptionReadingRules(
  reading: ScrapedSubscription,
  scope: SubscriptionScope,
  context: SubscriptionIssueContext
): { store: ScrapedSubscription } | { refused: 'ONE_EXCHANGE_OF_TWO' | 'NOTHING_READ' } {
  if (isNothingRead(reading)) return { refused: 'NOTHING_READ' };
  if (isPartialBook(context, scope)) return { refused: 'ONE_EXCHANGE_OF_TWO' };
  if (context.segment === 'SME' && scope === 'BSE_ONLY' && reading.niiSubscription !== undefined) {
    return { store: excludeMarketMaker(reading, isFinalReading(reading.timestamp, context.closeDate)) };
  }
  return { store: reading };
}
