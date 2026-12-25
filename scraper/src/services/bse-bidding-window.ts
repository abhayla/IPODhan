import { parseBSEDate } from '../scrapers/bse-api-scraper.js';

/**
 * The bidding window on a BSE board row. Both dates or neither, close after open: the board can carry a
 * same-day window, which is not a bidding window (an issue stays open at least three working days).
 * Every writer that takes dates from the board asks here.
 */
export function bseBiddingWindow(row: { Start_Dt: string; End_Dt: string }):
  | { kind: 'OK'; open: string; close: string }
  | { kind: 'MISSING' }
  | { kind: 'NOT_A_WINDOW'; open: string; close: string } {
  const open = parseBSEDate(row.Start_Dt);
  const close = parseBSEDate(row.End_Dt);
  if (!open || !close) return { kind: 'MISSING' };
  return close > open ? { kind: 'OK', open, close } : { kind: 'NOT_A_WINDOW', open, close };
}
