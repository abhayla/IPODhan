/**
 * The bidding cut-off of an IPO's close day, as an absolute instant (E-status-closeday-tz, OD-220).
 *
 * An IPO is open for bids until a time of day on its close day (17:00 IST by default), not until midnight. The
 * LABEL a reader sees turns Closed at that instant; the stored status stays OPEN until the IST day ends, so the
 * live subscription job and the scans and final-subscription pass after 17:00 (spec 2.1, D297) keep working.
 *
 * The per-issue time comes from ipo_details.upi_cutoff_time (spec row 47) when it parses; otherwise the default.
 * The instant is anchored to IST (UTC+5:30, no DST), never to the viewer's time zone.
 *
 * @module packages/shared/src/utils/bidding-cutoff
 */

/** Default bidding cut-off on the close day, IST 'HH:MM'. One config value, never per IPO. */
export const BIDDING_CUTOFF_DEFAULT_IST = '17:00';

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export interface CutoffTime {
  hours: number;
  minutes: number;
}

/** Parse "5:00 PM", "17:00", "5 PM", "5:00 PM on last day". Unparsable (or blank) input gives the default. */
export function parseCutoffTime(timeStr?: string | null): CutoffTime {
  const fallback = (): CutoffTime => {
    const [h, m] = BIDDING_CUTOFF_DEFAULT_IST.split(':').map(Number);
    return { hours: h, minutes: m };
  };
  if (!timeStr) return fallback();
  const clean = timeStr.trim().toUpperCase();

  const h24 = clean.match(/^(\d{1,2}):(\d{2})$/);
  if (h24) {
    const hours = Number(h24[1]);
    const minutes = Number(h24[2]);
    return hours < 24 && minutes < 60 ? { hours, minutes } : fallback();
  }

  const h12 = clean.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\b/);
  if (h12) {
    let hours = Number(h12[1]);
    const minutes = Number(h12[2] ?? '0');
    if (hours < 1 || hours > 12 || minutes > 59) return fallback();
    if (h12[3] === 'PM' && hours !== 12) hours += 12;
    else if (h12[3] === 'AM' && hours === 12) hours = 0;
    return { hours, minutes };
  }
  return fallback();
}

/** The cut-off instant (ms since epoch) of the close day 'YYYY-MM-DD' (a longer ISO string is cut to its date). */
export function biddingCutoffMs(closeDate: string, upiCutoffTime?: string | null): number {
  const { hours, minutes } = parseCutoffTime(upiCutoffTime);
  const [year, month, day] = closeDate.slice(0, 10).split('-').map(Number);
  return Date.UTC(year, month - 1, day, hours, minutes, 0) - IST_OFFSET_MS;
}

/** True from the cut-off instant of the close day onward (the close day itself, from the cut-off, and every later day). */
export function biddingEnded(closeDate: string, nowMs: number, upiCutoffTime?: string | null): boolean {
  return nowMs >= biddingCutoffMs(closeDate, upiCutoffTime);
}
