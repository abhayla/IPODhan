/**
 * D177: which IPOs have their documents read again on their own: open, upcoming, or closed in the last
 * 7 days (India date).
 */
import { istDayIso } from './ist-day';

export const REREAD_WINDOW_DAYS_AFTER_CLOSE = 7;

export function inRereadWindow(
  ipo: { status?: string | null; closeDate?: Date | string | null },
  now: Date
): boolean {
  const status = String(ipo.status ?? '').toUpperCase();
  if (status === 'WITHDRAWN' || status === 'POSTPONED') return false;
  const close = ipo.closeDate ? new Date(ipo.closeDate) : null;
  if (!close || !Number.isFinite(close.getTime())) return status === 'UPCOMING' || status === 'OPEN';
  return istDayIso(close) >= istDayIso(new Date(now.getTime() - REREAD_WINDOW_DAYS_AFTER_CLOSE * 86_400_000));
}
