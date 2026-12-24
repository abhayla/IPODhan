/**
 * OD-309: is a stored balance-sheet figure the Chittorgarh page's part-year column? One decision for the value fill,
 * which corrects such a copy, and for the daily gap check, which counts the ones readers still see.
 */
import type { WitnessTable } from '../scrapers/chittorgarh-detail-financials.js';

/** `financial_data` balance columns -> the page's metric. */
export const PART_YEAR_BALANCE_COLUMNS = {
  netWorth: 'netWorth', reservesAndSurplus: 'reserves', totalAssets: 'totalAssets', totalBorrowing: 'totalBorrowing',
} as const;

/** True when the page prints the stored number (₹ crore) for a part year and not for its latest 31 March. */
export function isPartYearCopy(table: WitnessTable, column: keyof typeof PART_YEAR_BALANCE_COLUMNS, stored: unknown): boolean {
  if (!('periods' in table) || stored === null || stored === undefined || stored === '') return false;
  const metric = PART_YEAR_BALANCE_COLUMNS[column];
  const printedFor = table.periods.filter(
    (p) => p.values[metric] !== undefined && Math.abs(Number(stored) - Math.round(p.values[metric]! * 100) / 100) < 0.005
  );
  const latest = table.periods.map((p) => p.end).filter((e) => e.endsWith('-03-31')).sort().at(-1);
  return printedFor.some((p) => !p.end.endsWith('-03-31')) && !printedFor.some((p) => p.end === latest);
}
