import { shareActionInForce } from './share-action';

/**
 * Share price after listing (row E-mockup-after-listing), worked from the stored end-of-day rows of the exchange files.
 * Figures that span more than one day (since-listing range, change since issue, chart) are served only when the history
 * starts on a proven listing day and has no price break: a split, bonus or a missed day would mix two price scales.
 * The exchange files do NOT adjust the previous close for a split or bonus: those come from the corporate action data
 * (`shareAction`), and the size of the move stays as the net for a missed day or an action not yet read.
 */
export interface DailyClose {
  date: string;
  exchange: 'NSE' | 'BSE';
  /** All null on a day both files were read and the share did not trade. */
  high: number | null;
  low: number | null;
  close: number | null;
  prevClose: number | null;
  volume: number | null;
}

export interface PriceSinceListing {
  /** The day of the last trade: every figure below is that day's. */
  date: string;
  /** Set when later files were read and hold no trade. */
  noTradeSince: boolean;
  exchange: 'NSE' | 'BSE';
  close: number;
  /** Null once the price series has a break: it is on another share basis than the last price. */
  issuePrice: number | null;
  previousClose: number | null;
  dayChange: number | null;
  dayChangePercent: number | null;
  dayLow: number;
  dayHigh: number;
  volume: number | null;
  sinceListing: { low: number; high: number } | null;
  changeSinceIssuePercent: number | null;
  /** At least two closes, oldest first; null otherwise. */
  chart: Array<{ date: string; close: number }> | null;
  /** The bonus or split that put the shown price on another basis than the issue price. */
  shareAction: ShareActionSinceListing | null;
}

export interface ShareActionSinceListing {
  exDate: string;
  note: string;
}

/** Rows read no later than this many days ago; older means the reading stopped or is still catching up. */
export const DAILY_CLOSE_MAX_AGE_DAYS = 7;
/**
 * A move beyond the usual 20% daily band is taken as a split, bonus or gap. The half point allows circuit rounding.
 * A bonus smaller than 1:4 stays under it and cannot be told from a price move.
 */
const BREAK_MOVE = 0.205;
/** NSE and BSE state the previous close to the paisa; 1% allows their rounding. */
const BREAK_PREV_CLOSE = 0.01;

type Traded = DailyClose & { high: number; low: number; close: number };

const round2 = (v: number): number => Math.round(v * 100) / 100;
const dayNumber = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

const jumped = (from: number, to: number): boolean => Math.abs(to / from - 1) > BREAK_MOVE;

function broken(previous: Traded, row: Traded): boolean {
  if (jumped(previous.close, row.close)) return true;
  // Each exchange's previous close is its own, so it is compared only within one exchange.
  if (row.exchange !== previous.exchange || !(Number(row.prevClose) > 0)) return false;
  return Math.abs(Number(row.prevClose) / previous.close - 1) > BREAK_PREV_CLOSE;
}

/**
 * A quote that must not be set beside the issue price yet: it, or a day in the stored closes, moved further than a
 * price band allows within the last week. The exchange files print the unadjusted previous close on a split's ex-date,
 * so nothing but the size of the move tells an unrecorded split from a real one. Held for one week, never on listing day.
 */
export function offIssueScale(rows: DailyClose[], price: number, on: { listingDate: string | null; today: string }): boolean {
  if (!on.listingDate || on.today <= on.listingDate) return false;
  const recent = (date: string): boolean => dayNumber(on.today) - dayNumber(date) <= DAILY_CLOSE_MAX_AGE_DAYS;
  const traded = rows
    .filter((r) => r.date >= on.listingDate! && Number(r.close) > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (traded.length === 0) return false;
  const last = traded[traded.length - 1];
  if (recent(last.date) && jumped(Number(last.close), price)) return true;
  return traded.some((r, i) => i > 0 && recent(r.date) && jumped(Number(traded[i - 1].close), Number(r.close)));
}

export function priceSinceListing(
  rows: DailyClose[],
  ipo: { listingDate: string | null; issuePrice: number | null; today: string; shareAction?: ShareActionSinceListing | null }
): PriceSinceListing | null {
  if (!ipo.listingDate) return null;
  const own = rows.filter((r) => r.date >= ipo.listingDate!).sort((a, b) => a.date.localeCompare(b.date));
  const traded = own.filter((r): r is Traded => Number(r.close) > 0 && Number(r.high) > 0 && Number(r.low) > 0);
  if (traded.length === 0) return null;
  const readThrough = own[own.length - 1].date;
  if (dayNumber(ipo.today) - dayNumber(readThrough) > DAILY_CLOSE_MAX_AGE_DAYS) return null;

  const first = traded[0];
  const last = traded[traded.length - 1];
  const issue = ipo.issuePrice && ipo.issuePrice > 0 ? ipo.issuePrice : null;
  // BSE states previous close 0 on a first day, NSE the issue price.
  const fromListing = first.date === ipo.listingDate &&
    (first.exchange === 'BSE' ? first.prevClose === 0 : issue !== null && first.prevClose === issue);
  const hasBreak = traded.some((row, i) => i > 0 && broken(traded[i - 1], row));
  // From the ex-date itself (OD-282), even while the last close read is still on the old basis.
  const action = ipo.shareAction && shareActionInForce(ipo.shareAction.exDate, ipo.today) ? ipo.shareAction : null;
  const rebased = hasBreak || action !== null;
  const unbroken = fromListing && !rebased;

  // On the ex-date the previous close is still on the old basis.
  const prev = action?.exDate !== last.date && Number(last.prevClose) > 0 && !jumped(Number(last.prevClose), last.close)
    ? Number(last.prevClose)
    : null;
  return {
    date: last.date,
    noTradeSince: readThrough > last.date,
    exchange: last.exchange,
    close: last.close,
    issuePrice: rebased ? null : issue,
    previousClose: prev,
    dayChange: prev === null ? null : round2(last.close - prev),
    dayChangePercent: prev === null ? null : round2(((last.close - prev) / prev) * 100),
    dayLow: last.low,
    dayHigh: last.high,
    volume: last.volume,
    sinceListing: unbroken ? { low: Math.min(...traded.map((r) => r.low)), high: Math.max(...traded.map((r) => r.high)) } : null,
    changeSinceIssuePercent: unbroken && issue !== null ? round2(((last.close - issue) / issue) * 100) : null,
    chart: unbroken && traded.length >= 2 ? traded.map((r) => ({ date: r.date, close: r.close })) : null,
    shareAction: action,
  };
}
