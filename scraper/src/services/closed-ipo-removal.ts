/**
 * D292 (requirement 2B.19): an IPO that closed more than one calendar month ago keeps no stored
 * files. Rows, statuses, source links and page values stay.
 *
 * Removal cannot be undone, so it needs proof the date rules did not make up: an exchange saw the
 * share trade, on or after the listing date and after any postponement. Status and timetable dates are
 * not proof, because the status step just before the purge derives the one from the other. Any doubt
 * keeps the files.
 *
 * No imports on purpose: `scripts/audit-document-store-size.mjs` loads this file from a plain
 * checkout to print the dry-run list, so the dry run and the purge are one decision.
 */
export type ClosedRemovalVerdict =
  | 'remove'
  /** Withdrawn keeps the purge's own rule. */
  | 'withdrawn'
  /** Never deleted, by any purge arm: the state or the dates do not say the issue is over. */
  | 'keep_postponed'
  /** Not LISTED or CLOSED: an open, upcoming or relaunched issue can still carry an old close date. */
  | 'keep_state_not_ended'
  /** Closed over one month ago, but no exchange record shows that the share traded. */
  | 'keep_no_trade_proof'
  | 'keep_dates_disagree'
  | 'keep_no_close_date'
  | 'keep_future_close'
  /** Closed one month ago or less: the purge's own rule. */
  | 'within_month';

/**
 * The latest day NSE or BSE itself shows the share trading, for the IPO row aliased `i`. Only two
 * stored records count, both written from an exchange's own answer, never from a date rule: a daily
 * closing price (a day read with no trade has none), and a listing price whose field record names
 * NSE or BSE as its source or as having confirmed that same figure.
 */
export const TRADED_DAY_SQL = `(SELECT max(x.d)::text FROM (
  SELECT c.trade_date AS d FROM listing_daily_closes c
   WHERE c.ipo_id = i.id AND c.exchange IN ('NSE', 'BSE') AND c.close_price > 0
  UNION ALL
  SELECT p.listing_date AS d FROM listing_performance p
    JOIN field_sources f ON f.ipo_id = p.ipo_id AND f.table_name = 'listing_performance' AND f.row_key = ''
     AND f.field_name = 'listingPrice'
   WHERE p.ipo_id = i.id AND p.listing_price > 0
     AND (f.source::text IN ('NSE', 'BSE')
          OR (f.data_lineage->>'confirmedBy' IN ('NSE', 'BSE')
              AND f.data_lineage->>'confirmedValue' = p.listing_price::numeric(10,2)::text))
) x)`;

/** The IST day one calendar month before `todayIst` ("YYYY-MM-DD"), clamped to that month's last day. */
export function oneMonthBefore(todayIst: string): string {
  const [y, m, d] = todayIst.split('-').map(Number);
  const year = m === 1 ? y - 1 : y;
  const month = m === 1 ? 12 : m - 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(Math.min(d, lastDay)).padStart(2, '0')}`;
}

/** A stored DATE as "YYYY-MM-DD": the driver's string, or its local-midnight Date. */
export function storedDay(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (typeof value === 'string') return /^\d{4}-\d{2}-\d{2}/.exec(value)?.[0] ?? null;
  if (Number.isNaN(value.getTime())) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${p(value.getMonth() + 1)}-${p(value.getDate())}`;
}

export function closedRemovalVerdict(ipo: {
  closeDate: Date | string | null | undefined;
  /** Required: a relaunch can move the open date past the stored close date. */
  openDate: Date | string | null | undefined;
  status: string | null | undefined;
  /** Required: IST day of `ipos.postponed_at`. */
  postponedDay: Date | string | null | undefined;
  /** Required: `ipos.listing_date`. */
  listingDate: Date | string | null | undefined;
  /** Required: the latest exchange trading day, read with `TRADED_DAY_SQL`. */
  tradedDay: Date | string | null | undefined;
  todayIst: string;
}): ClosedRemovalVerdict {
  const status = String(ipo.status ?? '').toUpperCase();
  if (status === 'WITHDRAWN') return 'withdrawn';
  if (status === 'POSTPONED') return 'keep_postponed';
  if (status !== 'LISTED' && status !== 'CLOSED') return 'keep_state_not_ended';
  const close = storedDay(ipo.closeDate);
  if (!close) return 'keep_no_close_date';
  if (close > ipo.todayIst) return 'keep_future_close';
  const open = storedDay(ipo.openDate);
  if (open && open > close) return 'keep_dates_disagree';
  if (close >= oneMonthBefore(ipo.todayIst)) return 'within_month';
  const listing = storedDay(ipo.listingDate);
  const traded = storedDay(ipo.tradedDay);
  const postponed = storedDay(ipo.postponedDay);
  const proven =
    listing !== null && traded !== null && traded >= listing && traded <= ipo.todayIst &&
    (postponed === null || traded > postponed);
  return proven ? 'remove' : 'keep_no_trade_proof';
}
