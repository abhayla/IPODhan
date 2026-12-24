/**
 * E-half-year-shown-as-year: whether a fiscal-year row covers a whole April to March year, and what to call it.
 *
 * The year of a part period is the fiscal year it falls in (six months to 30 September 2026 is stored as 2027),
 * so the year alone never says a row is a full year. A period end that is not in March is a part year. With no
 * period end, a row is a full year only once that year has ended (31 March of `fiscalYear` is past).
 */
import { istDayIso } from './ist-day';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface PeriodRow {
  fiscalYear: number;
  periodEnd?: string | null;
}

export const fiscalYearEnded = (fiscalYear: number, todayIst: string = istDayIso()): boolean =>
  `${fiscalYear}-03-31` < todayIst;

export const isFullYearRow = (row: PeriodRow, todayIst: string = istDayIso()): boolean =>
  row.periodEnd ? row.periodEnd.slice(5, 7) === '03' : fiscalYearEnded(row.fiscalYear, todayIst);

/** "6M Sep 2026" for a part year; null for a full year or a row with no period end. */
export function partYearLabel(periodEnd: string | null | undefined): string | null {
  if (!periodEnd) return null;
  const month = Number(periodEnd.slice(5, 7));
  if (!month || month === 3) return null;
  const months = ((month + 8) % 12) + 1;
  return `${months}M ${MONTHS[month - 1]} ${periodEnd.slice(0, 4)}`;
}

/** The rows a reader may see: a row with no period end whose year has not ended is not proven to be anything. */
export const showableRows = <T extends PeriodRow>(rows: readonly T[], todayIst: string = istDayIso()): T[] =>
  rows.filter((r) => !!r.periodEnd || fiscalYearEnded(r.fiscalYear, todayIst));
