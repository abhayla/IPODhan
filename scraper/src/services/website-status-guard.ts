/**
 * E-one-day-window-sets-closed (requirement 1.5): the status follows the dates and the exchange,
 * never a website's label alone. A website's record can carry dates that are outranked or refused
 * (a one-day window) while the status read off them is still written. So a status from any source
 * other than an exchange or an admin may never run ahead of the bidding window the row holds.
 * Once the window has ended the dates say CLOSED, and LISTED stays with the listing evidence rule.
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { EXCHANGE_SOURCES, LADDER_RANK, ladderDay } from '@ipodhan/shared/utils/ipo-status-ladder';

export interface StoredBiddingDates {
  openDate?: unknown;
  closeDate?: unknown;
}

export function statusRunsAheadOfWindow(
  source: string,
  incomingStatus: unknown,
  dates: StoredBiddingDates,
  now: Date = new Date()
): boolean {
  if (source === 'ADMIN' || EXCHANGE_SOURCES.has(source)) return false;
  const rank = LADDER_RANK[String(incomingStatus ?? '').toUpperCase()];
  if (rank === undefined) return false;
  const today = istDayIso(now);
  const open = ladderDay(dates.openDate);
  const close = ladderDay(dates.closeDate);
  if (close && close < today) return false;
  if (open && open > today) return rank > LADDER_RANK.UPCOMING;
  return !!(open || close) && rank > LADDER_RANK.OPEN;
}
