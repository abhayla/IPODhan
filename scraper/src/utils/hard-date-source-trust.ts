/**
 * Hard-date source trust for a brand-new IPO row (T-292 P2-5).
 *
 * A row's first insert has no history to corroborate against — whichever source
 * happens to run first gets to assert open/close/listing dates unopposed. Only the
 * exchanges themselves (NSE/BSE), the regulatory filing (DRHP), or a manual admin
 * override are authoritative enough to do that alone. A mid-trust aggregator
 * (Moneycontrol, the generic API fallback) asserting dates on a row
 * nobody else has touched yet is exactly the Priority Jewels shape: December 2026
 * open/close dates rendered as fact from a single uncorroborated source, on a page
 * where every other unknown honestly renders TBA/N/A.
 */

const AUTHORITATIVE_HARD_DATE_SOURCES_ON_CREATE = ['NSE', 'BSE', 'DRHP', 'ADMIN'] as const;

/**
 * @returns true when `source` may assert open/close/listing dates on a FIRST
 *          insert without a second corroborating source. False for any other
 *          source — `hardDatesToKeepOnCreate` decides what it may keep.
 */
export function isAuthoritativeForHardDatesOnCreate(source: string): boolean {
  return (AUTHORITATIVE_HARD_DATE_SOURCES_ON_CREATE as readonly string[]).includes(source);
}

/** Longest open-to-close window a created row may carry (same limit as the dates pass, OD-183). */
const MAX_CREATE_WINDOW_DAYS = 21;

function dayOf(v: unknown): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  return null;
}

/**
 * Which hard dates a brand-new row may keep on its first insert (OD-202, amends T-292 P2-5 / #180).
 * Exchanges, DRHP and admin keep all three. CHITTORGARH keeps open and close date when the window is
 * whole and plausible (open on or before close, at most 21 days) and agrees with its status: CLOSED or
 * LISTED with a close date before today's IST day, UPCOMING or OPEN with a close date not yet past.
 * A new row is created because the page lists these dates (D46), and the update path takes the same
 * values on the next read, so dropping them on create only left the page dateless until then
 * (E-cg-new-row-no-dates). Listing date is never kept here; the dates pass fills it with its own checks.
 * Every other case (missing date, other status or source) loses all three.
 * `todayIst` is the IST calendar day (YYYY-MM-DD); a Date is read by its UTC day, a string by its prefix.
 */
export function hardDatesToKeepOnCreate(
  source: string,
  data: { status?: unknown; openDate?: unknown; closeDate?: unknown },
  todayIst: string
): { openDate: boolean; closeDate: boolean; listingDate: boolean } {
  if (isAuthoritativeForHardDatesOnCreate(source)) return { openDate: true, closeDate: true, listingDate: true };
  const none = { openDate: false, closeDate: false, listingDate: false };
  if (source !== 'CHITTORGARH') return none;
  const ended = data.status === 'CLOSED' || data.status === 'LISTED';
  if (!ended && data.status !== 'UPCOMING' && data.status !== 'OPEN') return none;
  const open = dayOf(data.openDate);
  const close = dayOf(data.closeDate);
  if (!open || !close || open > close || (close < todayIst) !== ended) return none;
  const days = Math.round((Date.parse(close) - Date.parse(open)) / 86400000);
  if (days > MAX_CREATE_WINDOW_DAYS) return none;
  return { openDate: true, closeDate: true, listingDate: false };
}
