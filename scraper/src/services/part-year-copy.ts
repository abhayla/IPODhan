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

export interface PartYearBlank {
  column: keyof typeof PART_YEAR_BALANCE_COLUMNS;
  previous: string;
}

/**
 * D107 (amends OD-252): on a page that may not write a value, a stored figure may still be blanked when it is
 * unproven, equals the page's part-year column and equals no 31 March column of the same line.
 */
export function partYearBlanks(
  table: WitnessTable,
  stored: {
    financialData: Readonly<Record<string, string | number | null | undefined>> | null;
    provenance: ReadonlyMap<string, { source: string; marked: boolean }>;
    receipts: ReadonlyArray<{ tableName: string; rowKey: string; fieldName: string; value: unknown }>;
    adminHeld: ReadonlySet<string>;
  }
): PartYearBlank[] {
  if (!('periods' in table) || stored.adminHeld.has('financial_data.*')) return [];
  return (Object.keys(PART_YEAR_BALANCE_COLUMNS) as Array<PartYearBlank['column']>).flatMap((column) => {
    const value = stored.financialData?.[column];
    if (value === null || value === undefined || value === '' || !isPartYearCopy(table, column, value)) return [];
    const same = (other: unknown) => Math.abs(Number(value) - Math.round(Number(other) * 100) / 100) < 0.005;
    const metric = PART_YEAR_BALANCE_COLUMNS[column];
    const p = stored.provenance.get(`financial_data||${column}`);
    const held =
      stored.adminHeld.has(`financial_data.${column}`) ||
      (p && !(p.source === 'CHITTORGARH' && !p.marked)) ||
      stored.receipts.some((r) => r.tableName === 'financial_data' && r.rowKey === '' && r.fieldName === column && same(r.value));
    const fullYear = table.periods.some((x) => x.end.endsWith('-03-31') && x.values[metric] !== undefined && same(x.values[metric]));
    return held || fullYear ? [] : [{ column, previous: String(value) }];
  });
}
