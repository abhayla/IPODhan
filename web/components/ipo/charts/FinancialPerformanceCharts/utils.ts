/**
 * Utility Functions for Financial Performance Charts
 *
 * Provides data transformation, margin calculation, and validation helpers
 * for financial chart components.
 */

import { hasStatementFigure } from '@/lib/ipo-detail/document-financials';
import { isFullYearRow, partYearLabel, showableRows } from '@ipodhan/shared/utils/statement-period';
import { sanitizeStatementRows } from '@ipodhan/shared/utils/financial-sanity';
import { calculateGrowth } from '@/lib/utils/chart-data';
import type {
  FinancialDataFromDB,
  FinancialStatementView,
  FinancialChartDataWithMargins,
  GrowthTrend,
  FinancialRatioItem,
} from './types';

/**
 * Convert Drizzle numeric string to number
 *
 * Drizzle ORM returns PostgreSQL numeric/decimal types as strings
 * to preserve precision. This helper safely converts to number.
 *
 * @param value - String value from database
 * @returns Parsed number or null if invalid
 *
 * @example
 * ```ts
 * parseNumeric("1234.56"); // Returns 1234.56
 * parseNumeric(null); // Returns null
 * parseNumeric(""); // Returns null
 * ```
 */
export function parseNumeric(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = parseFloat(value);
  return isNaN(parsed) ? null : parsed;
}

/**
 * Calculate profit margin percentage
 *
 * Formula: (Profit / Revenue) × 100
 *
 * @param revenue - Revenue in crores
 * @param profit - Profit in crores
 * @returns Profit margin percentage or null if cannot calculate
 *
 * @example
 * ```ts
 * calculateProfitMargin(1000, 200); // Returns 20.0
 * calculateProfitMargin(1000, -50); // Returns -5.0 (loss)
 * calculateProfitMargin(0, 100); // Returns null (division by zero)
 * calculateProfitMargin(null, 100); // Returns null
 * ```
 */
export function calculateProfitMargin(
  revenue: number | null,
  profit: number | null
): number | null {
  if (revenue === null || profit === null || revenue === 0) return null;
  return (profit / revenue) * 100;
}

/**
 * Calculate EBITDA margin percentage
 *
 * Formula: (EBITDA / Revenue) × 100
 *
 * @param revenue - Revenue in crores
 * @param ebitda - EBITDA in crores
 * @returns EBITDA margin percentage or null if cannot calculate
 *
 * @example
 * ```ts
 * calculateEBITDAMargin(1000, 300); // Returns 30.0
 * calculateEBITDAMargin(1000, 0); // Returns 0.0
 * calculateEBITDAMargin(0, 300); // Returns null (division by zero)
 * ```
 */
export function calculateEBITDAMargin(
  revenue: number | null,
  ebitda: number | null
): number | null {
  if (revenue === null || ebitda === null || revenue === 0) return null;
  return (ebitda / revenue) * 100;
}

type ChartFigures = Pick<FinancialChartDataWithMargins, 'revenue' | 'profit' | 'ebitda' | 'totalIncome'>;

const toCrore = (v: string | null | undefined, unit: string): number | null => {
  const n = parseNumeric(v);
  if (n === null) return null;
  if (unit === 'MILLION') return n / 10;
  if (unit === 'LAKH') return n / 100;
  return n;
};

type Measure = keyof ChartFigures;

const STATEMENT_MEASURES: Array<[Measure, 'revenue' | 'pat' | 'ebitda' | 'totalIncome']> = [
  ['revenue', 'revenue'], ['profit', 'pat'], ['ebitda', 'ebitda'], ['totalIncome', 'totalIncome'],
];

/** `year:measure` for every figure a statement row holds and the sanity check refuses: no column may bring it back. */
function refusedFigures(statements: FinancialStatementView[], priceCap?: number | null): Set<string> {
  // Only a full year speaks for a year: a part-year row of the same year vouches for nothing.
  const fullYears = statements.filter((r) => isFullYearRow(r));
  // The check judges a year against the others, so part-year rows count towards that scale.
  const { rows } = sanitizeStatementRows(fullYears, { priceCap, scaleRows: statements.filter((r) => !isFullYearRow(r)) });
  const kept = new Set<string>();
  for (const row of rows) {
    for (const [measure, key] of STATEMENT_MEASURES) {
      if (parseNumeric(row[key]) !== null) kept.add(`${row.fiscalYear}:${row.basis}:${measure}`);
    }
  }
  const refused = new Set<string>();
  for (const row of fullYears) {
    for (const [measure, key] of STATEMENT_MEASURES) {
      if (parseNumeric(row[key]) !== null && !kept.has(`${row.fiscalYear}:${row.basis}:${measure}`)) {
        refused.add(`${row.fiscalYear}:${measure}`);
      }
    }
  }
  return refused;
}

/**
 * Figures per full fiscal year: the FY2022-FY2024 columns, then every full year the statement rows
 * print, on one basis (restated when there is one). The columns stop at FY2024; later years exist only in the rows.
 */
function chartFigures(
  data: FinancialDataFromDB | null,
  statements: FinancialStatementView[],
  priceCap?: number | null
): Map<number, ChartFigures> {
  const years = new Map<number, ChartFigures>();
  const put = (year: number, next: ChartFigures) => {
    const old = years.get(year);
    const merged = {
      revenue: next.revenue ?? old?.revenue ?? null,
      profit: next.profit ?? old?.profit ?? null,
      ebitda: next.ebitda ?? old?.ebitda ?? null,
      totalIncome: next.totalIncome ?? old?.totalIncome ?? null,
    };
    if (Object.values(merged).some((v) => v !== null)) years.set(year, merged);
  };
  const refused = refusedFigures(statements, priceCap);
  for (const fy of [2022, 2023, 2024] as const) {
    const column = (measure: Measure) =>
      refused.has(`${fy}:${measure}`) ? null : parseNumeric(data?.[`${measure}Fy${fy}`]);
    put(fy, {
      revenue: column('revenue'),
      profit: column('profit'),
      ebitda: column('ebitda'),
      totalIncome: column('totalIncome'),
    });
  }
  const full = showableRows(sanitizeStatementRows(statements, { priceCap }).rows.filter(hasStatementFigure))
    .filter((r) => isFullYearRow(r));
  const restated = full.filter((r) => r.basis === 'RESTATED');
  for (const row of restated.length > 0 ? restated : full) {
    put(row.fiscalYear, {
      revenue: toCrore(row.revenue, row.unit),
      profit: toCrore(row.pat, row.unit),
      ebitda: toCrore(row.ebitda, row.unit),
      totalIncome: toCrore(row.totalIncome, row.unit),
    });
  }
  return years;
}

export function transformFinancialDataWithMargins(
  data: FinancialDataFromDB | null,
  statements: FinancialStatementView[] = [],
  priceCap?: number | null
): FinancialChartDataWithMargins[] {
  const figures = chartFigures(data, statements, priceCap);
  return [...figures.keys()]
    .sort((a, b) => a - b)
    .map((year) => {
      const f = figures.get(year)!;
      const previous = figures.get(year - 1);
      return {
        year: `FY${year}`,
        ...f,
        profitMargin: calculateProfitMargin(f.revenue, f.profit),
        ebitdaMargin: calculateEBITDAMargin(f.revenue, f.ebitda),
        revenueGrowth: calculateGrowth(previous?.revenue ?? null, f.revenue),
        profitGrowth: calculateGrowth(previous?.profit ?? null, f.profit),
        ebitdaGrowth: calculateGrowth(previous?.ebitda ?? null, f.ebitda),
      };
    });
}

/**
 * A chart needs two points of its own series. The top line is revenue, or total income when revenue
 * has fewer than two; the two are never plotted on one line.
 */
export function chartSeries(rows: FinancialChartDataWithMargins[]) {
  const two = (points: FinancialChartDataWithMargins[]) => (points.length >= 2 ? points : []);
  const revenue = two(rows.filter((r) => r.revenue !== null));
  return {
    topLine:
      revenue.length > 0
        ? revenue.map((r) => ({ ...r, totalIncome: null }))
        : two(rows.filter((r) => r.totalIncome !== null)).map((r) => ({ ...r, revenue: null })),
    profit: two(rows.filter((r) => r.profit !== null)),
    ebitda: two(rows.filter((r) => r.ebitda !== null)),
  };
}

/** True when at least one chart has its two points. */
export function hasMinimumFinancialData(
  data: FinancialDataFromDB | null,
  statements: FinancialStatementView[] = [],
  priceCap?: number | null
): boolean {
  const series = chartSeries(transformFinancialDataWithMargins(data, statements, priceCap));
  return series.topLine.length + series.profit.length + series.ebitda.length > 0;
}

/**
 * Calculate growth trends for all financial metrics
 *
 * Analyzes growth patterns and determines if metrics are improving,
 * declining, or stable.
 *
 * @param data - Transformed financial data with growth rates
 * @returns Array of growth trend analyses
 *
 * @example
 * ```ts
 * const trends = calculateGrowthTrends(chartData);
 * // Returns: [
 * //   {
 * //     metric: 'Revenue',
 * //     growth2023: 50.0,
 * //     growth2024: 33.33,
 * //     averageGrowth: 41.67,
 * //     trend: 'improving'
 * //   },
 * //   ...
 * // ]
 * ```
 */
export function calculateGrowthTrends(
  data: FinancialChartDataWithMargins[]
): GrowthTrend[] {
  if (data.length < 2) return [];

  const trends: GrowthTrend[] = [];

  // Helper to determine trend direction
  const getTrendDirection = (
    growth2023: number | null,
    growth2024: number | null
  ): 'improving' | 'declining' | 'stable' => {
    if (growth2023 === null && growth2024 === null) return 'stable';
    if (growth2023 === null) return growth2024! > 0 ? 'improving' : 'declining';
    if (growth2024 === null) return growth2023 > 0 ? 'improving' : 'declining';

    // Both exist - check if growth is accelerating
    if (growth2024 > growth2023) return 'improving';
    if (growth2024 < growth2023) return 'declining';
    return 'stable';
  };

  // Helper to calculate average growth
  const getAverageGrowth = (
    growth2023: number | null,
    growth2024: number | null
  ): number | null => {
    const values = [growth2023, growth2024].filter((v): v is number => v !== null);
    if (values.length === 0) return null;
    return values.reduce((sum, val) => sum + val, 0) / values.length;
  };

  // Revenue trend
  const revenueGrowth2023 = data.find((d) => d.year === 'FY2023')?.revenueGrowth || null;
  const revenueGrowth2024 = data.find((d) => d.year === 'FY2024')?.revenueGrowth || null;
  trends.push({
    metric: 'Revenue',
    growth2023: revenueGrowth2023,
    growth2024: revenueGrowth2024,
    averageGrowth: getAverageGrowth(revenueGrowth2023, revenueGrowth2024),
    trend: getTrendDirection(revenueGrowth2023, revenueGrowth2024),
  });

  // Profit trend
  const profitGrowth2023 = data.find((d) => d.year === 'FY2023')?.profitGrowth || null;
  const profitGrowth2024 = data.find((d) => d.year === 'FY2024')?.profitGrowth || null;
  trends.push({
    metric: 'Profit',
    growth2023: profitGrowth2023,
    growth2024: profitGrowth2024,
    averageGrowth: getAverageGrowth(profitGrowth2023, profitGrowth2024),
    trend: getTrendDirection(profitGrowth2023, profitGrowth2024),
  });

  // EBITDA trend
  const ebitdaGrowth2023 = data.find((d) => d.year === 'FY2023')?.ebitdaGrowth || null;
  const ebitdaGrowth2024 = data.find((d) => d.year === 'FY2024')?.ebitdaGrowth || null;
  trends.push({
    metric: 'EBITDA',
    growth2023: ebitdaGrowth2023,
    growth2024: ebitdaGrowth2024,
    averageGrowth: getAverageGrowth(ebitdaGrowth2023, ebitdaGrowth2024),
    trend: getTrendDirection(ebitdaGrowth2023, ebitdaGrowth2024),
  });

  return trends;
}

type YearNamed = 'currentRatio' | 'quickRatio' | 'inventoryTurnover';

/**
 * Cards for the figures no other block prints. ROE, RoNW and P/E have their own KPI tiles.
 * A liquidity or turnover ratio is shown only with the year of its column, unless an admin saved it.
 */
export function prepareFinancialRatios(
  data: FinancialDataFromDB,
  adminFinal: readonly string[] = []
): FinancialRatioItem[] {
  const ratios: FinancialRatioItem[] = [];
  const named = (label: string, year: number | undefined) => (year ? `${label} (FY${year})` : label);
  const times = (
    value: number,
    label: string,
    description: string,
    bands: (v: number) => FinancialRatioItem['colorScheme']
  ) => {
    const colorScheme = bands(value);
    ratios.push({
      label,
      value: `${value.toFixed(2)}x`,
      rawValue: value,
      trend: colorScheme === 'green' ? 'up' : colorScheme === 'red' ? 'down' : 'neutral',
      trendPercentage: null,
      description,
      unit: 'x',
      colorScheme,
    });
  };

  const debtToEquity = parseNumeric(data.debtToEquity);
  if (debtToEquity !== null) {
    times(debtToEquity, named('Debt-to-Equity', data.periodYears?.debtToEquity), 'Leverage ratio - Lower is better',
      (v) => (v <= 1 ? 'green' : v <= 2 ? 'blue' : 'red'));
  }

  const dated = (field: YearNamed, label: string, description: string, bands: (v: number) => FinancialRatioItem['colorScheme']) => {
    const value = parseNumeric(data[field]);
    const year = field === 'quickRatio' ? undefined : data.periodYears?.[field];
    if (value === null || (!year && !adminFinal.includes(field))) return;
    times(value, named(label, year), description, bands);
  };
  dated('currentRatio', 'Current Ratio', 'Liquidity ratio - Ability to cover short-term liabilities',
    (v) => (v >= 1.5 ? 'green' : v >= 1 ? 'blue' : 'red'));
  dated('quickRatio', 'Quick Ratio', 'Short-term liquidity without inventory',
    (v) => (v >= 1 ? 'green' : v >= 0.5 ? 'blue' : 'red'));
  dated('inventoryTurnover', 'Inventory Turnover', 'How many times stock was sold in the year', () => 'gray');

  return ratios;
}

/** Stored amounts (₹ Cr) that the statements table does not print for their year. */
export function prepareStoredAmounts(
  data: FinancialDataFromDB | null,
  statements: FinancialStatementView[],
  priceCap?: number | null,
  documentTables = false
): FinancialRatioItem[] {
  if (!data) return [];
  const { years, rows } = restatedStatementTable(statements, priceCap);
  const printed = (label: string, year?: number) =>
    rows
      .find((r) => r.label === label)
      ?.values.some((v, i) => v !== null && (year === undefined || years[i].fiscalYear === year)) ?? false;
  const out: FinancialRatioItem[] = [];
  const refused = refusedFigures(statements, priceCap);
  const add = (raw: string | null | undefined, label: string, key?: string) => {
    const value = parseNumeric(raw);
    if (value === null || (key && refused.has(key))) return;
    out.push({
      label,
      value: formatFinancialValue(value),
      rawValue: value,
      trend: 'neutral',
      trendPercentage: null,
      description: '',
      unit: '₹ Cr',
      colorScheme: 'gray',
    });
  };
  const netWorthYear = data.periodYears?.netWorth;
  if (!printed('Net worth (₹ Cr)', netWorthYear)) {
    add(data.netWorth, netWorthYear ? `Net Worth (FY${netWorthYear})` : 'Net Worth');
  }
  // Total assets print only in the document tables, and only while those are switched on.
  if (!documentTables || !statements.some((s) => (s as { totalAssets?: string | null }).totalAssets)) add(data.totalAssets, 'Total Assets');
  for (const fy of [2022, 2023, 2024] as const) {
    if (!printed('Revenue from operations (₹ Cr)', fy)) add(data[`revenueFy${fy}`], `Revenue (FY${fy})`, `${fy}:revenue`);
    if (!printed('Total income (₹ Cr)', fy)) add(data[`totalIncomeFy${fy}`], `Total Income (FY${fy})`, `${fy}:totalIncome`);
    if (!printed('EBITDA (₹ Cr)', fy)) add(data[`ebitdaFy${fy}`], `EBITDA (FY${fy})`, `${fy}:ebitda`);
    if (!printed('Profit after tax (₹ Cr)', fy)) add(data[`profitFy${fy}`], `Profit after Tax (FY${fy})`, `${fy}:profit`);
  }
  return out;
}

/**
 * Format revenue/profit/EBITDA for display in charts
 *
 * Formats values in crores with proper decimal precision
 *
 * @param value - Value in crores
 * @param decimals - Number of decimal places (default: 2)
 * @returns Formatted string
 *
 * @example
 * ```ts
 * formatFinancialValue(1234.56); // "₹1,234.56 Cr"
 * formatFinancialValue(1234.56, 0); // "₹1,235 Cr"
 * formatFinancialValue(null); // "N/A"
 * ```
 */
export function formatFinancialValue(
  value: number | null,
  decimals: number = 2
): string {
  if (value === null) return 'N/A';

  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);

  return `₹${formatted} Cr`;
}

/**
 * Format growth percentage with color indicator
 *
 * @param value - Growth percentage
 * @returns Formatted string with +/- prefix
 *
 * @example
 * ```ts
 * formatGrowthPercentage(15.67); // "+15.67%"
 * formatGrowthPercentage(-5.23); // "-5.23%"
 * formatGrowthPercentage(0); // "0.00%"
 * formatGrowthPercentage(null); // "N/A"
 * ```
 */
export function formatGrowthPercentage(value: number | null): string {
  if (value === null) return 'N/A';

  const sign = value >= 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}%`;
}

/** The rows the restated-statements table prints; none means the table is not drawn. */
export function restatedStatementTable(stored: FinancialStatementView[], priceCap?: number | null) {
  // A stored figure that is impossible or contradicts its neighbours is never printed.
  const { rows: statements } = sanitizeStatementRows(stored, { priceCap });

  const years = showableRows(statements.filter(hasStatementFigure))
    .sort((a, b) => a.fiscalYear - b.fiscalYear)
    .map((y) => ({ ...y, label: partYearLabel(y.periodEnd) ?? `FY${y.fiscalYear}` }));

  const toNumber = (v: string | null): number | null => {
    if (v === null || v === '') return null;
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : null;
  };

  // Amount columns are stored in the row's own unit; show every figure in the
  // crores the rest of the page uses so years can be compared at a glance.
  const toCrore = (v: string | null, unit: string): number | null => {
    const n = toNumber(v);
    if (n === null) return null;
    if (unit === 'MILLION') return n / 10;
    if (unit === 'LAKH') return n / 100;
    return n;
  };

  // The document's own return on net worth wins; a figure worked out here is another basis
  // (closing net worth, exceptional items in) and says so.
  const stated = years.map((y) => (isFullYearRow(y) ? toNumber(y.ronw ?? null) : null));
  const returnOnNetWorth = stated.some((v) => v !== null)
    ? { label: 'RoNW (%), as stated in the offer document', suffix: '%', values: stated }
    : {
        label: 'Return on net worth (%), worked out: profit after tax ÷ year-end net worth',
        suffix: '%',
        values: years.map((y) => {
          if (!isFullYearRow(y)) return null;
          const pat = toNumber(y.pat);
          const nw = toNumber(y.netWorth);
          return pat === null || nw === null || nw <= 0 ? null : (pat / nw) * 100;
        }),
      };

  const rows: Array<{ label: string; values: Array<number | null>; suffix?: string }> = [
    { label: 'Revenue from operations (₹ Cr)', values: years.map((y) => toCrore(y.revenue, y.unit)) },
    { label: 'Total income (₹ Cr)', values: years.map((y) => toCrore(y.totalIncome, y.unit)) },
    { label: 'EBITDA (₹ Cr)', values: years.map((y) => toCrore(y.ebitda, y.unit)) },
    { label: 'Profit after tax (₹ Cr)', values: years.map((y) => toCrore(y.pat, y.unit)) },
    { label: 'Net worth (₹ Cr)', values: years.map((y) => toCrore(y.netWorth, y.unit)) },
    {
      label: 'Operating cash flow (₹ Cr)',
      values: years.map((y) => toCrore(y.opCashFlow, y.unit)),
    },
    { label: 'Basic EPS (₹)', values: years.map((y) => toNumber(y.epsBasic)) },
    { label: 'Diluted EPS (₹)', values: years.map((y) => toNumber(y.epsDiluted)) },
    returnOnNetWorth,
    { label: 'DSCR', values: years.map((y) => toNumber(y.dscr)) },
    { label: 'Rent expense (₹ Cr)', values: years.map((y) => toCrore(y.rentExpense, y.unit)) },
  ].filter((r) => r.values.some((v) => v !== null));

  return { years, rows };
}

/** Whether the Financials section prints anything; its tab and links follow this. */
export function hasFinancialsContent(
  data: FinancialDataFromDB | null,
  statements: FinancialStatementView[],
  priceCap?: number | null,
  adminFinal: readonly string[] = [],
  documentTables = false
): boolean {
  return (
    hasMinimumFinancialData(data, statements, priceCap) ||
    restatedStatementTable(statements, priceCap).rows.length > 0 ||
    (data !== null && prepareFinancialRatios(data, adminFinal).length > 0) ||
    prepareStoredAmounts(data, statements, priceCap, documentTables).length > 0
  );
}
