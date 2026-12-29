/**
 * E-one-day-window-sets-closed (requirement 1.5): the status follows the dates and the exchange,
 * never a website's label alone. A website's record can carry dates that are outranked or refused
 * (a one-day window) while the status read off them is still written. So a status from any source
 * other than an exchange or an admin may never run ahead of the bidding window the row holds.
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { EXCHANGE_SOURCES, LADDER_RANK, ladderDay } from '@ipodhan/shared/utils/ipo-status-ladder';

const isExchangeOrAdmin = (source: string) => source === 'ADMIN' || EXCHANGE_SOURCES.has(source);

export interface StoredBiddingDates {
  openDate?: unknown;
  closeDate?: unknown;
}

/**
 * Judged against the STORED dates only: the dates the same record carries never vouch for its own
 * label. CLOSED and LISTED need a stored close date that has passed (the status updater closes the
 * IPO from that date anyway); OPEN needs a stored date that shows bidding has started.
 */
export function statusRunsAheadOfWindow(
  source: string,
  incomingStatus: unknown,
  stored: StoredBiddingDates,
  now: Date = new Date()
): boolean {
  if (isExchangeOrAdmin(source)) return false;
  const rank = LADDER_RANK[String(incomingStatus ?? '').toUpperCase()];
  if (rank === undefined || rank <= LADDER_RANK.UPCOMING) return false;
  const today = istDayIso(now);
  const open = ladderDay(stored.openDate);
  const close = ladderDay(stored.closeDate);
  if (open && open > today) return true;
  if (rank === LADDER_RANK.OPEN) return !open && !(close && close >= today);
  return !(close && close < today);
}

/**
 * The date side of the same record: a website close date before the stored open date would make the
 * status updater close an IPO that has not finished bidding. Refused until the two agree.
 */
export function websiteCloseBeforeStoredOpen(source: string, incomingClose: unknown, storedOpen: unknown): boolean {
  if (isExchangeOrAdmin(source)) return false;
  const open = ladderDay(storedOpen);
  const close = ladderDay(incomingClose);
  return !!open && !!close && close < open;
}
