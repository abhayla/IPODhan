import { istDayIso } from '@ipodhan/shared/utils/ist-day';

/**
 * Server-safe predicate: is this IPO "live" (currently open) — i.e. worth
 * fetching latest subscription figures for? Used by listing pages to scope the
 * live-metrics batch to the few open IPOs instead of the whole year's list.
 *
 * Days are IST market dates (the web process runs TZ=UTC). An IPO stays live to the END of its
 * close IST day on purpose: the final subscription read runs after the bidding cut-off (after
 * the 19:30 scan has run, D297), so the live figures must still be fetched then (OD-220 keeps stored OPEN to the
 * end of the day for the same reason).
 *
 * Call it as `isLiveIPO(ipo)`, never as a bare `.filter(isLiveIPO)`: filter would pass the index as `now`.
 */
export function isLiveIPO(ipo: LiveStatusInput, now: Date = new Date()): boolean {
  if (ipo.status === 'OPEN') return true;
  if (ipo.openDate && ipo.closeDate) {
    const today = istDayIso(now);
    const openDay = String(ipo.openDate).slice(0, 10);
    const closeDay = String(ipo.closeDate).slice(0, 10);
    return today >= openDay && today <= closeDay;
  }
  return false;
}

interface LiveStatusInput {
  openDate: string | null;
  closeDate: string | null;
  status: string;
}

const DAY_MS = 86_400_000;
export const HUB_CLOSED_WINDOW_DAYS = 30;

/**
 * Default year of the hub pages. One IST clock: the web process runs TZ=UTC, so
 * `new Date().getFullYear()` is still last year for 5h30m after midnight IST on 1 Jan.
 */
export function hubDefaultYear(now: Date = new Date()): number {
  return Number(istDayIso(now).slice(0, 4));
}

/** IST day (YYYY-MM-DD) that is `days` before `todayIst`. */
export function istDayMinus(todayIst: string, days: number): string {
  const ms = Date.parse(`${todayIst}T00:00:00Z`) - days * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

interface HubRowInput {
  openDate: string | null;
  closeDate: string | null;
  status: string;
}

/**
 * Should the hub list for `year` carry this row? E1676 / design reviews/20261214-D-E1676-4.
 * A row opening in `year` always stays. When the page has no ?year (includeLiveOtherYears),
 * rows of another open-year stay only if they belong in the Upcoming, Open or Closed (30 days)
 * sections: a year boundary must not hide a January opener or a December closer.
 * Dates are YYYY-MM-DD strings, compared as strings.
 */
export function keepForHubYear(
  ipo: HubRowInput,
  year: number,
  includeLiveOtherYears: boolean,
  todayIst: string = istDayIso()
): boolean {
  if (!ipo.openDate) return false;
  if (Number(ipo.openDate.slice(0, 4)) === year) return true;
  if (!includeLiveOtherYears) return false;
  const cutoff30 = istDayMinus(todayIst, HUB_CLOSED_WINDOW_DAYS);
  if (['UPCOMING', 'OPEN', 'CLOSED'].includes(ipo.status) && ipo.closeDate && ipo.closeDate >= cutoff30) {
    return true;
  }
  return ipo.status === 'UPCOMING' && !ipo.closeDate && ipo.openDate >= todayIst;
}
