import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { biddingEnded } from '@ipodhan/shared/utils/bidding-cutoff';

type DayInput = Date | string | null | undefined;

export interface TimelineMilestoneInput {
  status: string;
  openDate?: DayInput;
  closeDate?: DayInput;
  allotmentDate?: DayInput;
  listingDate?: DayInput;
  basisOfAllotmentDate?: DayInput;
  initiationOfRefundsDate?: DayInput;
  creditOfSharesDate?: DayInput;
  upiCutoffTime?: string | null;
}

/** Stored dates are market days: 'YYYY-MM-DD' (or an ISO timestamp cut to its day). Never a viewer-zone instant. */
function dayOf(value: DayInput): string | null {
  if (!value) return null;
  const text = value instanceof Date ? value.toISOString() : String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null;
}

/**
 * Which of the 8 timeline steps is current, 1..8 (OD-220 clarification).
 *
 * Every step compares IST market days, so a viewer's zone never moves a step. The Bidding Close step is reached from
 * the bidding cut-off instant of the close day (17:00 IST by default, or the IPO's own cut-off) once `nowMs` is
 * known. While `nowMs` is null (server render and first client render) it is reached only when the IST day is past
 * the close day, so the first paint matches the server and the cut-off applies right after hydration.
 */
export function getCurrentMilestone(input: TimelineMilestoneInput, nowMs: number | null): number {
  if (input.status === 'LISTED') return 8;
  const today = istDayIso(new Date(nowMs ?? Date.now()));
  const reached = (value: DayInput): boolean => {
    const day = dayOf(value);
    return day !== null && today >= day;
  };

  if (reached(input.listingDate)) return 8;
  if (reached(input.creditOfSharesDate)) return 7;
  if (reached(input.initiationOfRefundsDate)) return 6;
  if (reached(input.allotmentDate)) return 5;
  if (reached(input.basisOfAllotmentDate)) return 4;

  const closeDay = dayOf(input.closeDate);
  if (closeDay) {
    // A row served as CLOSED on its close day is past bidding before the browser clock is read (requirement 9.3).
    const closed =
      nowMs === null
        ? today > closeDay || (input.status === 'CLOSED' && today === closeDay)
        : biddingEnded(closeDay, nowMs, input.upiCutoffTime);
    if (closed) return 3;
  }
  if (reached(input.openDate)) return 2;
  return 1;
}
