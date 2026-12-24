/**
 * Document reading 4a: what the IPO page shows from the offer document's own ratios and balance-sheet
 * totals (`financial_statements`), behind a switch that is off until the coordinator turns it on.
 */
import { switchOn } from '@ipodhan/shared/utils/slot-switches';
import type { FinancialStatementRow } from '@ipodhan/shared/repositories/financial-statements-repository';
import { hideUnprovenPeriodFigures, isAdminFinal, type KpiPeriods } from '@ipodhan/shared/utils/kpi-period';
import { isFullYearRow, partYearLabel, showableRows } from '@ipodhan/shared/utils/statement-period';
import { sanitizeFinancialRatios } from '@ipodhan/shared/utils/financial-sanity';

export const documentFinancialTablesOn = (): boolean => switchOn('ENABLE_DOCUMENT_FINANCIAL_TABLES');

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

const periodLabel = (row: FinancialStatementRow): string =>
  partYearLabel(row.periodEnd) ?? `FY${String(row.fiscalYear).slice(-2)}`;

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
  const columns = showableRows(oneBasis(rows))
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

/** ROE and RoNW as the offer document states them for its latest full year. */
export interface StatedReturns {
  roe: number | null;
  ronw: number | null;
  fiscalYear: number;
  basis: 'consolidated' | 'standalone' | 'restated';
}

/**
 * Only the latest full year of one basis, and only a row whose March period end the document gave:
 * an older year, a part year or an unread value leaves the figure blank.
 */
export function statedReturns(rows: readonly FinancialStatementRow[]): StatedReturns | null {
  const latest = latestFullYear(rows);
  if (!latest?.periodEnd) return null;
  const roe = read(latest, 'roe', 'ratio');
  const ronw = read(latest, 'ronw', 'ratio');
  if (roe === null && ronw === null) return null;
  const basis =
    latest.isConsolidated === true ? 'consolidated'
    : latest.isConsolidated === false || latest.basis === 'STANDALONE' ? 'standalone'
    : 'restated';
  return { roe, ronw, fiscalYear: latest.fiscalYear, basis };
}

type AdminField = 'roe' | 'ronw' | 'debtToEquity' | 'preIpoEps' | 'postIpoEps';

const adminHolds = (stored: Partial<Record<AdminField | 'kpiPeriods', unknown>>, field: AdminField): boolean =>
  stored[field] !== null && stored[field] !== undefined &&
  isAdminFinal(field, Number(stored[field]), stored.kpiPeriods as KpiPeriods | null);

/** An admin's saved ROE or RoNW is final (OD-102): the document's figure does not replace it. */
export function withoutAdminFinal(
  stated: StatedReturns | null,
  stored: { roe?: unknown; ronw?: unknown; kpiPeriods?: unknown } | null | undefined
): StatedReturns | null {
  if (!stated || !stored) return stated;
  const roe = adminHolds(stored, 'roe') ? null : stated.roe;
  const ronw = adminHolds(stored, 'ronw') ? null : stated.ronw;
  return roe === null && ronw === null ? null : { ...stated, roe, ronw };
}

const latestFullYear = (rows: readonly FinancialStatementRow[]): FinancialStatementRow | undefined =>
  oneBasis(rows)
    .filter((r) => isFullYearRow(r))
    .sort((a, b) => b.fiscalYear - a.fiscalYear)[0];

/**
 * With the switch on, the page's ratios come from the document (latest full year) or stay blank:
 * the third-party refresh values in `financial_data` are no longer printed. Two things are never removed:
 * a value an admin saved (OD-102), and anything on an IPO whose document gave no full-year row, where
 * there is nothing to replace them with.
 */
export function withDocumentRatios<T extends object | null | undefined>(
  financialData: T,
  rows: readonly FinancialStatementRow[]
): T {
  if (!documentFinancialTablesOn() || !financialData) return financialData;
  const latest = latestFullYear(rows);
  if (!latest) return financialData;
  const stored = financialData as Partial<Record<AdminField | 'kpiPeriods', unknown>>;
  const pick = (field: AdminField, fromDocument: unknown) =>
    adminHolds(stored, field) ? stored[field] : (fromDocument ?? null);
  return {
    ...financialData,
    roe: pick('roe', latest.roe),
    ronw: pick('ronw', latest.ronw),
    debtToEquity: pick('debtToEquity', latest.debtToEquity),
    preIpoEps: pick('preIpoEps', null),
    postIpoEps: pick('postIpoEps', null),
  };
}

type RatioRow = Parameters<typeof sanitizeFinancialRatios>[0];

/**
 * A `financial_data` row as a reader sees it: the one resolution for the page, the score and the APIs.
 * Pass the row already through `gateFinancialData` and the statements through `gateStatements`.
 */
export function printableFinancials<T extends NonNullable<RatioRow>>(
  gated: T | null,
  statements: readonly FinancialStatementRow[],
  priceCap: number | null | undefined
) {
  const shown = hideUnprovenPeriodFigures(
    withDocumentRatios(sanitizeFinancialRatios(gated, { priceCap, statements }), statements),
    statements
  );
  // E-roe-tile-blank: a return the offer document states wins, whatever the switch says, unless an admin saved one.
  const stated = withoutAdminFinal(statedReturns(statements), gated);
  if (!shown || !stated) return shown;
  const row = shown as { roe?: string | null; ronw?: string | null };
  return {
    ...shown,
    roe: stated.roe?.toString() ?? row.roe ?? null,
    ronw: stated.ronw?.toString() ?? row.ronw ?? null,
    periodYears: {
      ...shown.periodYears,
      ...(stated.roe === null ? {} : { roe: stated.fiscalYear }),
      ...(stated.ronw === null ? {} : { ronw: stated.fiscalYear }),
    },
  };
}
