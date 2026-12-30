/**
 * The status a reader is told (requirement 9.3, OD-220). The stored `ipos.status` stays OPEN until the IST day ends
 * so the final subscription read keeps working; no reader surface may repeat that OPEN once bidding has ended.
 * Web only, and never written back to the database.
 */
import { biddingEnded } from '@ipodhan/shared/utils/bidding-cutoff';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';

/** The latest close day 'YYYY-MM-DD' whose default cut-off has passed: today (IST) from 17:00, else yesterday. */
export function lastEndedCloseDay(nowMs: number): string {
  const today = istDayIso(new Date(nowMs));
  if (biddingEnded(today, nowMs)) return today;
  return istDayIso(new Date(nowMs - 24 * 60 * 60 * 1000));
}

/**
 * A stored OPEN reads CLOSED once its bidding has ended, on the close day and on any later day the status job has not
 * run. Every other status, and an OPEN whose close date is blank or still ahead, is returned unchanged.
 */
export function readerStatus<S extends string>(
  status: S,
  closeDate: string | null | undefined,
  nowMs: number,
  upiCutoffTime?: string | null,
): S | 'CLOSED' {
  return status === 'OPEN' && closeDate && biddingEnded(closeDate, nowMs, upiCutoffTime) ? 'CLOSED' : status;
}
