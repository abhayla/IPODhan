import { biddingCutoffMs } from '@ipodhan/shared/utils/bidding-cutoff';

/**
 * Plain arithmetic behind the "Chance of allotment" card.
 *
 * Shown only from a reading stored AFTER the bidding cut-off of the close day (the IPO's own upi_cutoff_time, else
 * 17:00 IST; same function as the status label, OD-220), so bids can no longer change. OD-176 says the exchange's
 * very last figure can still differ a little from the close-day evening read, so the card says "latest figure",
 * never "final". Anything earlier, SME issues and missing inputs return null: blank rather than a guess.
 */
export interface AllotmentChanceInput {
  status: string;
  /** MAINBOARD or SME. SME issues have a larger minimum application, so the one-lot wording does not hold. */
  segment?: string | null;
  /** ipo_details.upi_cutoff_time when known; blank uses the 17:00 IST default. */
  upiCutoffTime?: string | null;
  /** IST close date, YYYY-MM-DD (a longer ISO string is cut to its date). */
  closeDate: string | Date | null | undefined;
  /** Retail subscription multiple of the latest stored snapshot. */
  retailSubscription: string | number | null | undefined;
  /** When that snapshot was stored (instant). */
  snapshotAt: string | Date | null | undefined;
}

export type AllotmentChance =
  | { kind: 'oversubscribed'; multiple: number; oneIn: number; percent: number }
  | { kind: 'not-oversubscribed'; multiple: number };

function closeDayIso(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  const text = value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

export function computeAllotmentChance(input: AllotmentChanceInput): AllotmentChance | null {
  if (input.status !== 'CLOSED' && input.status !== 'LISTED') return null;
  if (input.segment !== 'MAINBOARD') return null;
  const closeDay = closeDayIso(input.closeDate);
  if (!closeDay || !input.snapshotAt) return null;
  const at = input.snapshotAt instanceof Date ? input.snapshotAt : new Date(input.snapshotAt);
  if (Number.isNaN(at.getTime()) || at.getTime() < biddingCutoffMs(closeDay, input.upiCutoffTime)) return null;

  if (input.retailSubscription === null || input.retailSubscription === undefined) return null;
  const multiple = Number(input.retailSubscription);
  if (!Number.isFinite(multiple) || multiple <= 0) return null;

  if (multiple <= 1) return { kind: 'not-oversubscribed', multiple };
  return { kind: 'oversubscribed', multiple, oneIn: multiple, percent: 100 / multiple };
}

/** "5.3" under 10, whole number from 10 up, so "1 in 5.3" and "1 in 42". */
export function formatOneIn(value: number): string {
  return value < 10 ? value.toFixed(1).replace(/\.0$/, '') : Math.round(value).toLocaleString('en-IN');
}

export function formatChancePercent(percent: number): string {
  return percent >= 10 ? `${Math.round(percent)}%` : `${percent.toFixed(1)}%`;
}

/**
 * Whether the allotment is already done, so a forward-looking ratio would mislead (OD-227). Done once the IST calendar
 * day is AFTER the allotment date (the allotment day itself still shows the card). With no usable allotment date, the
 * listing date stands in; with neither, never done. A stored date earlier than the close date is bad data and is not
 * trusted (it would show the note right after close). Dates are YYYY-MM-DD or Date; `todayIst` is the IST day.
 */
export function isAllotmentDone(input: {
  allotmentDate?: string | Date | null;
  listingDate?: string | Date | null;
  closeDate?: string | Date | null;
  todayIst: string;
}): boolean {
  const close = closeDayIso(input.closeDate);
  const usable = (value: string | Date | null | undefined): string | null => {
    const day = closeDayIso(value);
    return day !== null && (close === null || day >= close) ? day : null;
  };
  const reference = usable(input.allotmentDate) ?? usable(input.listingDate);
  return reference !== null && input.todayIst > reference;
}

/** The card is for MAINBOARD issues that have closed; the same gate decides whether the "allotment done" note shows. */
export function isAllotmentCardIssue(input: { status: string; segment?: string | null }): boolean {
  return (input.status === 'CLOSED' || input.status === 'LISTED') && input.segment === 'MAINBOARD';
}
