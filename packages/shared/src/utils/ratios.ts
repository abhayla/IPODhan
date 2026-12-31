/**
 * E-ratio-calculate-own (D133, requirement 7.5): net asset value, return on equity and debt to equity,
 * worked out only when the offer document prints none. No page calls these yet: requirement 7.6 lets a
 * formula be shown only after it matched 20 filings (scripts/ops/ratio-proof.ts).
 *
 * Both inputs come from one statement row, so one year, basis and unit. Callers pass rows that have
 * already been through `sanitizeStatementRows`, as the pages do.
 */
import { isFullYearRow } from './statement-period';
import { num, RUPEES_PER_UNIT } from './valuation';

export interface RatioRow {
  fiscalYear: number;
  periodEnd?: string | null;
  unit?: string | null;
  pat?: string | number | null;
  netWorth?: string | number | null;
  totalBorrowing?: string | number | null;
  epsBasic?: string | number | null;
  nav?: string | number | null;
  roe?: string | number | null;
  debtToEquity?: string | number | null;
}

export type RatioBlank =
  | 'part_year'
  | 'unit_unknown'
  | 'missing_net_worth'
  | 'net_worth_not_positive'
  | 'missing_pat'
  | 'missing_borrowings'
  | 'negative_borrowings'
  | 'missing_share_count'
  | 'share_count_not_verified'
  | 'share_count_not_matched';

export type Ratio =
  | { value: number; source: 'printed' | 'calculated' }
  | { value: null; reason: RatioBlank };

/**
 * How far the share count may sit from the year's weighted average (profit / basic EPS, which is restated
 * for bonus and split) before shares must have been issued or the count is wrong. Printed EPS is rounded.
 */
export const SHARE_COUNT_TOLERANCE = 0.05;

const round2 = (n: number): number => Math.round(n * 100) / 100;
const blank = (reason: RatioBlank): Ratio => ({ value: null, reason });
const calculated = (n: number): Ratio => ({ value: round2(n), source: 'calculated' });

/** The year's net worth in the row's unit, or why nothing may be divided by it. */
function netWorthOf(row: RatioRow, todayIst: string): { netWorth: number; perUnit: number } | RatioBlank {
  if (!isFullYearRow(row, todayIst)) return 'part_year';
  const perUnit = RUPEES_PER_UNIT[(row.unit ?? '').toUpperCase()];
  if (perUnit === undefined) return 'unit_unknown';
  const netWorth = num(row.netWorth);
  if (netWorth === null) return 'missing_net_worth';
  return netWorth > 0 ? { netWorth, perUnit } : 'net_worth_not_positive';
}

/** Percent. A loss gives a negative return. */
export function returnOnEquity(row: RatioRow, todayIst: string): Ratio {
  const printed = num(row.roe);
  if (printed !== null) return { value: printed, source: 'printed' };
  const base = netWorthOf(row, todayIst);
  if (typeof base === 'string') return blank(base);
  const pat = num(row.pat);
  return pat === null ? blank('missing_pat') : calculated((pat / base.netWorth) * 100);
}

/** Times. */
export function debtToEquity(row: RatioRow, todayIst: string): Ratio {
  const printed = num(row.debtToEquity);
  if (printed !== null) return { value: printed, source: 'printed' };
  const base = netWorthOf(row, todayIst);
  if (typeof base === 'string') return blank(base);
  const borrowings = num(row.totalBorrowing);
  if (borrowings === null) return blank('missing_borrowings');
  return borrowings < 0 ? blank('negative_borrowings') : calculated(borrowings / base.netWorth);
}

/**
 * Rupees per share. `shares` is the count after every bonus and split (`ipo_valuation.shares_pre_issue`),
 * used only when the year's own profit and basic EPS show the company already had about that many.
 */
export function netAssetValuePerShare(row: RatioRow, shares: number | null | undefined, todayIst: string): Ratio {
  const printed = num(row.nav);
  if (printed !== null) return { value: printed, source: 'printed' };
  const base = netWorthOf(row, todayIst);
  if (typeof base === 'string') return blank(base);
  if (!shares || shares <= 0) return blank('missing_share_count');
  const pat = num(row.pat);
  const eps = num(row.epsBasic);
  const weighted = pat !== null && eps !== null && eps !== 0 ? (pat * base.perUnit) / eps : null;
  if (weighted === null || weighted <= 0) return blank('share_count_not_verified');
  if (Math.abs(shares / weighted - 1) > SHARE_COUNT_TOLERANCE) return blank('share_count_not_matched');
  return calculated((base.netWorth * base.perUnit) / shares);
}
