/**
 * What a subscription reading may claim before it is stored (row E-sub-nii-market-maker).
 *
 * 1. A mainboard IPO on both exchanges: one exchange's book is a part of the bids, never the IPO's
 *    subscription. It is not stored, so the page shows the last both-exchange figure or nothing.
 * 2. An SME IPO: the exchange's NII row includes the market maker's reserved shares (BSE, Neptune
 *    Holidays 23 Dec 2026: 14,27,200 offered = 10,59,200 NII + 3,68,000 market maker). The market maker
 *    comes out of NII. The total stays the exchange's own and the page says what it includes. When the
 *    reserved share count is unknown, NII is left blank.
 */
import { isNothingRead, isPartialBook } from '@ipodhan/shared/utils/subscription-book';
import type { ScrapedSubscription } from '../utils/validators.js';

export interface SubscriptionIssueContext {
  segment: string | null;
  listingExchanges: string[] | null;
}

export type SubscriptionScope = 'BSE_ONLY' | 'NSE_ONLY' | 'CONSOLIDATED' | null;

export function excludeMarketMaker(reading: ScrapedSubscription): ScrapedSubscription {
  const reserved = reading.marketMakerShares;
  const offered = reading.niiSharesOffered;
  const bid = reading.niiSharesBid;
  const next: ScrapedSubscription = { ...reading };

  if (!reserved || offered === undefined || bid === undefined || offered <= reserved) {
    delete next.niiSubscription;
    delete next.niiSharesOffered;
    delete next.niiSharesBid;
    delete next.bNIISubscription;
    delete next.sNIISubscription;
    return next;
  }

  // The market maker bids its whole portion in one application. Until it does, the exchange's NII bids
  // are the public's alone and are below that portion.
  const publicBid = bid >= reserved ? bid - reserved : bid;
  next.niiSharesOffered = offered - reserved;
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
  if (context.segment === 'SME' && reading.niiSubscription !== undefined) return { store: excludeMarketMaker(reading) };
  return { store: reading };
}
