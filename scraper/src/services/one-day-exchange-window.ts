/**
 * E-utazzo-dates-conflict. An IPO bids for at least three working days (SEBI ICDR reg. 266), yet BSE's
 * record 8177 states 24 to 24 December for an issue whose prospectus states 28 to 30. The exchanges rank
 * above every other source for dates, and a repeated exchange value releases the live-IPO hold, so the
 * record is judged here, as a whole, before any of it can be weighed: a one-day window never replaces a
 * stored window of more than one day. A correction notice arrives as a document and is not judged.
 * A website's one-day window is refused for any row, a new one included. The BSE board walk and BSE opening-day job already take only a close-after-open pair
 * (`bse-bidding-window.ts`); this covers the record write doors and every NSE reading.
 */
import { logger } from '../utils/logger.js';

/** Offers for sale, rights and debt issues may run for a day; these may not. */
const MULTI_DAY_OFFERINGS: ReadonlySet<string> = new Set(['IPO', 'FPO']);
const WINDOW_STATUSES: ReadonlySet<string> = new Set(['UPCOMING', 'OPEN', 'CLOSED']);

export interface BiddingWindow {
  openDate?: unknown;
  closeDate?: unknown;
}

export interface StoredWindow extends BiddingWindow {
  id?: string;
  slug?: string | null;
  offeringType?: unknown;
}

const day = (v: unknown): string | null => {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
};

export function refusesOneDayWindow(source: string, incoming: BiddingWindow, stored: StoredWindow | null | undefined): boolean {
  const website = source === 'CHITTORGARH';
  if (source !== 'NSE' && source !== 'BSE' && !website) return false;
  // A new row (no stored one) is judged on the record's own offering type.
  const offeringType = stored ? stored.offeringType : (incoming as StoredWindow).offeringType;
  if (offeringType != null && !MULTI_DAY_OFFERINGS.has(String(offeringType))) return false;
  const open = day(incoming.openDate);
  if (!open || open !== day(incoming.closeDate)) return false;
  // E-one-day-window-sets-closed: a website's one-day window is never taken, whatever the row holds;
  // with a blank close date it would otherwise close an IPO from its own label.
  if (website) return true;
  if (!stored) return false;
  // E-exchange-one-day-closes-early: an exchange's one-day window is taken only by a row with no dates
  // or already that one day; a row holding just one of its two dates would be closed early.
  return day(stored.openDate) !== day(stored.closeDate);
}

/**
 * The record without the refused window and the status that was read off it. A new row
 * (`stored === null`) cannot be created without a status: a Closed label is kept, so a finished issue
 * never shows as upcoming (E-one-day-create-shows-upcoming); any other starts as UPCOMING.
 */
export function withoutRefusedWindow<T extends object>(record: T, stored?: StoredWindow | null): T {
  const out: Record<string, unknown> = { ...(record as Record<string, unknown>) };
  delete out.openDate;
  delete out.closeDate;
  if (WINDOW_STATUSES.has(String(out.status))) {
    if (stored !== null) delete out.status;
    else if (out.status !== 'CLOSED') out.status = 'UPCOMING';
  }
  return out as T;
}

/**
 * The refusal is a log line with its counter, never a `data_conflicts` row: an open row on openDate or
 * closeDate makes the status updater hold UPCOMING -> OPEN and OPEN -> CLOSED, which would freeze the
 * IPO this guard protects. The daily BSE reference read reports the difference.
 */
export function reportRefusedWindow(source: string, incoming: BiddingWindow, stored: StoredWindow | null): void {
  logger.warn(
    { counter: 'one_day_window_refused', ipoId: stored?.id ?? null, slug: stored?.slug ?? null, source, incoming: day(incoming.openDate), storedOpen: day(stored?.openDate), storedClose: day(stored?.closeDate) },
    'one-day window refused: stored dates and status kept'
  );
}
