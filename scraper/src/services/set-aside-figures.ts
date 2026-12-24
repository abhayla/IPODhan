/**
 * E-stored-standalone-figures-stay: a stored figure that the incoming final document prints only on a
 * standalone statement, or in another company's table, is not the group's. Left in place it blocks the
 * group's figure through the cross-document check, or stays on screen for a year the group statements
 * do not print. The reader proves which figures those are (`set_aside_figures.py`).
 */
const COLUMNS = ['revenue', 'totalIncome', 'pat', 'netWorth', 'ebitda', 'epsBasic', 'epsDiluted'] as const;
type SetAsideColumn = (typeof COLUMNS)[number];

export interface ClearedCell {
  fiscalYear: number;
  basis: string;
  column: SetAsideColumn;
  value: string;
}

/**
 * `rows` with every proven cell nulled. A row is judged only in the unit the document prints
 * (`documentUnit`): the reader's numbers are as printed, and a converted match would be a guess.
 */
export function stripSetAside<T extends object>(
  rows: readonly T[],
  setAside: unknown,
  documentUnit: string | null,
  held: ReadonlySet<string> = new Set()
): { rows: T[]; cleared: ClearedCell[] } {
  const cleared: ClearedCell[] = [];
  if (!setAside || typeof setAside !== 'object' || !documentUnit) return { rows: [...rows], cleared };
  const printed = setAside as Partial<Record<SetAsideColumn, unknown>>;
  const cents = (v: unknown): number => Math.round(Number(v) * 100);
  const out = rows.map((row) => {
    const source = row as Record<string, unknown>;
    if (source.unit !== documentUnit) return row;
    const next = { ...source };
    for (const column of COLUMNS) {
      const values = printed[column];
      const stored = source[column];
      if (held.has(column) || !Array.isArray(values) || stored === null || stored === undefined) continue;
      // Zero and near-zero figures recur in any table and prove nothing.
      if (Math.abs(Number(stored)) < 1 || !values.some((v) => cents(v) === cents(stored))) continue;
      next[column] = null;
      cleared.push({ fiscalYear: Number(source.fiscalYear), basis: String(source.basis), column, value: String(stored) });
    }
    return next as T;
  });
  return { rows: out, cleared };
}

const YEAR_COLUMNS: Partial<Record<SetAsideColumn, string>> = {
  revenue: 'revenueFy',
  totalIncome: 'totalIncomeFy',
  pat: 'profitFy',
  ebitda: 'ebitdaFy',
};

/**
 * The `financial_data` columns that still hold a copy of a cleared cell: the FY2022-FY2024 slots, and
 * net worth and EPS when the cleared year is the latest one stored. A column is named only when its
 * stored number is the set-aside one (`asStored` puts the cell into the column's unit): another
 * reading's figure for the same year is not this document's to remove.
 */
export function setAsideFinancialDataColumns(
  cleared: readonly ClearedCell[],
  latestStoredFy: number,
  stored: object | null,
  asStored: (column: string, value: number) => number
): string[] {
  const columns = new Set<string>();
  if (!stored) return [];
  const cents = (v: number): number => Math.round(v * 100);
  const blankIfCopy = (target: string, value: string): void => {
    const held = (stored as Record<string, unknown>)[target];
    if (held === null || held === undefined) return;
    if (cents(Number(held)) === cents(asStored(target, Number(value)))) columns.add(target);
  };
  for (const { fiscalYear, column, value } of cleared) {
    const stem = YEAR_COLUMNS[column];
    if (stem && fiscalYear >= 2022 && fiscalYear <= 2024) blankIfCopy(`${stem}${fiscalYear}`, value);
    if (fiscalYear !== latestStoredFy) continue;
    if (column === 'netWorth') blankIfCopy('netWorth', value);
    if (column === 'epsBasic') blankIfCopy('eps', value);
  }
  return [...columns];
}
