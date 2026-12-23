/**
 * Document reading 4a: what the IPO page shows from the offer document's own ratios and balance-sheet
 * totals (`financial_statements`), behind a switch that is off until the coordinator turns it on.
 */
import type { FinancialStatementRow } from '@ipodhan/shared/repositories/financial-statements-repository';

export const documentFinancialTablesOn = (): boolean => process.env.ENABLE_DOCUMENT_FINANCIAL_TABLES === 'true';

/** Amounts are stored in the unit the document printed; divide to read them in crore. */
export const UNIT_DIVISOR: Record<string, number> = { MILLION: 10, LAKH: 100, CRORE: 1 };

const STATEMENT_FIGURES = [
  'revenue', 'totalIncome', 'ebitda', 'pat', 'netWorth', 'epsBasic', 'epsDiluted', 'opCashFlow', 'dscr', 'rentExpense',
] as const;

/** A year row holding only document ratios adds no column to the statement tables. */
export const hasStatementFigure = (row: object): boolean =>
  STATEMENT_FIGURES.some((key) => {
    const v = (row as Record<string, unknown>)[key];
    return v !== null && v !== undefined && v !== '';
  });

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const METRICS = [
  { key: 'roe', label: 'Return on equity (%)', group: 'ratio' },
  { key: 'ronw', label: 'Return on net worth (%)', group: 'ratio' },
  { key: 'roce', label: 'Return on capital employed (%)', group: 'ratio' },
  { key: 'debtToEquity', label: 'Debt to equity (times)', group: 'ratio' },
  { key: 'nav', label: 'Net asset value per share (₹)', group: 'ratio' },
  { key: 'totalAssets', label: 'Total assets (₹ Cr)', group: 'money' },
  { key: 'totalLiabilities', label: 'Total liabilities (₹ Cr)', group: 'money' },
  { key: 'totalBorrowing', label: 'Borrowings (₹ Cr)', group: 'money' },
  { key: 'reserves', label: 'Reserves (₹ Cr)', group: 'money' },
] as const;

export type DocumentMetricKey = (typeof METRICS)[number]['key'];

const isFullYear = (periodEnd: string | null | undefined): boolean => !periodEnd || periodEnd.slice(5, 7) === '03';

function periodLabel(row: FinancialStatementRow): string {
  if (isFullYear(row.periodEnd)) return `FY${String(row.fiscalYear).slice(-2)}`;
  const [year, month, day] = (row.periodEnd as string).split('-').map(Number);
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

function read(row: FinancialStatementRow, key: DocumentMetricKey, group: 'ratio' | 'money'): number | null {
  const raw = row[key];
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  if (group === 'ratio') return n;
  const divisor = UNIT_DIVISOR[row.unit];
  return divisor ? n / divisor : null;
}

/** One basis per table: the restated rows, or the standalone ones when there are none. */
function oneBasis(rows: readonly FinancialStatementRow[]): FinancialStatementRow[] {
  const restated = rows.filter((r) => r.basis === 'RESTATED');
  return restated.length > 0 ? restated : [...rows];
}

export function documentFinancialColumns(rows: readonly FinancialStatementRow[]) {
  const columns = oneBasis(rows)
    .filter((r) => METRICS.some((m) => read(r, m.key, m.group) !== null))
    .sort((a, b) => a.fiscalYear - b.fiscalYear)
    .map((r) => ({
      row: r,
      label: periodLabel(r),
      basis: r.isConsolidated === true ? 'Consolidated' : r.isConsolidated === false ? 'Standalone' : null,
    }));
  const metrics = METRICS.map((m) => ({
    key: m.key,
    label: m.label,
    group: m.group,
    values: columns.map((c) => {
      const v = read(c.row, m.key, m.group);
      return v === null ? null : v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    }),
  })).filter((m) => m.values.some((v) => v !== null));
  return { columns, metrics };
}

/**
 * With the switch on, the page's ratios come from the document (latest full year) or stay blank:
 * the third-party refresh values in `financial_data` are no longer printed.
 */
export function withDocumentRatios<T extends object | null | undefined>(
  financialData: T,
  rows: readonly FinancialStatementRow[]
): T {
  if (!documentFinancialTablesOn() || !financialData) return financialData;
  const latest = oneBasis(rows)
    .filter((r) => isFullYear(r.periodEnd))
    .sort((a, b) => b.fiscalYear - a.fiscalYear)
    .find((r) => r.roe || r.ronw || r.debtToEquity);
  return {
    ...financialData,
    roe: latest?.roe ?? null,
    ronw: latest?.ronw ?? null,
    debtToEquity: latest?.debtToEquity ?? null,
    preIpoEps: null,
    postIpoEps: null,
  };
}
