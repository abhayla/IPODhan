/** E-ratio-cards-hidden-one-year: a finance value the record holds is on the page, with its year where one is stored. */
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import FinancialPerformanceCharts from '@/components/ipo/charts/FinancialPerformanceCharts';
import {
  chartSeries,
  hasMinimumFinancialData,
  prepareStoredAmounts,
  transformFinancialDataWithMargins,
} from '@/components/ipo/charts/FinancialPerformanceCharts/utils';
import type { FinancialDataFromDB } from '@/components/ipo/charts/FinancialPerformanceCharts/types';

const statement = (fiscalYear: number, over: object = {}) => ({
  fiscalYear, periodEnd: `${fiscalYear}-03-31`, basis: 'RESTATED', unit: 'LAKH', revenue: '1850', totalIncome: '1860',
  ebitda: null, pat: '82', netWorth: null, epsBasic: '1.25', epsDiluted: '1.20', opCashFlow: null, dscr: null,
  rentExpense: null, ...over,
});
const data = (over: object) => ({ periodYears: {}, ...over }) as unknown as FinancialDataFromDB;
const page = (financialData: FinancialDataFromDB, statements = [statement(2026)], adminFinal: string[] = []) =>
  render(
    <FinancialPerformanceCharts financialData={financialData} companyName="Fixture" status="CLOSED"
      statements={statements} priceCap={84} adminFinal={adminFinal} />
  ).container.textContent ?? '';

describe('ratio cards need one value, not two years', () => {
  it('shows current ratio and inventory turnover with the year of their column', () => {
    const text = page(data({ currentRatio: '1.45', inventoryTurnover: '3.20', periodYears: { currentRatio: 2026, inventoryTurnover: 2025 } }));
    expect(text).toContain('Current Ratio (FY2026)');
    expect(text).toContain('1.45x');
    expect(text).toContain('Inventory Turnover (FY2025)');
    expect(text).toContain('3.20x');
  });

  it('shows no ratio that has no year stored', () => {
    const text = page(data({ currentRatio: '1.23', inventoryTurnover: '0.67', quickRatio: '0.90' }));
    expect(text).not.toContain('1.23x');
    expect(text).not.toContain('0.67x');
    expect(text).not.toContain('0.90x');
  });

  it("shows an admin's saved ratio with no year", () => {
    const text = page(data({ currentRatio: '1.23' }), [statement(2026)], ['currentRatio']);
    expect(text).toContain('Current Ratio');
    expect(text).toContain('1.23x');
    expect(text).not.toContain('Current Ratio (FY');
  });

  it('draws no card for a return or P/E, which the KPI tiles show', () => {
    const text = page(data({ roe: '71.15', ronw: '40.00', peRatio: '10.37' }));
    expect(text).not.toContain('71.15');
    expect(text).not.toContain('10.37');
  });
});

describe('a stored amount the statements table does not print', () => {
  it('is shown, with its year where one is stored', () => {
    const text = page(data({ netWorth: '21.06', totalAssets: '62.37', ebitdaFy2024: '4.71', periodYears: { netWorth: 2026 } }));
    expect(text).toContain('Net Worth (FY2026)');
    expect(text).toContain('21.06');
    expect(text).toContain('Total Assets');
    expect(text).toContain('EBITDA (FY2024)');
  });

  it('is not repeated when the table prints that year', () => {
    const text = page(data({ netWorth: '21.06', periodYears: { netWorth: 2026 } }), [statement(2026, { netWorth: '2106' })]);
    expect(text).not.toContain('Net Worth (FY2026)');
  });

  it('keeps the section on a page that has no statement rows', () => {
    expect(page(data({ netWorth: '85.55' }), [])).toContain('85.55');
  });
});

describe('years after FY2024', () => {
  const statements = [statement(2025), statement(2026, { revenue: '3700', totalIncome: '3720' })];

  it('count towards the two points a chart needs, in crore', () => {
    expect(hasMinimumFinancialData(null, statements)).toBe(true);
    const rows = transformFinancialDataWithMargins(null, statements);
    expect(rows.map((r) => r.year)).toEqual(['FY2025', 'FY2026']);
    expect(rows[1]).toMatchObject({ revenue: 37, revenueGrowth: 100 });
  });

  it('one year still draws no chart', () => {
    expect(hasMinimumFinancialData(data({ revenueFy2024: '18.50' }), [])).toBe(false);
  });

  it('prints diluted EPS on its own line, beside basic EPS', () => {
    const text = page(data({}), statements);
    expect(text).toContain('Basic EPS (₹)');
    expect(text).toContain('Diluted EPS (₹)');
  });
});

describe('a figure the statements table refuses', () => {
  // Total income far below revenue is impossible, so the table prints no total income.
  const impossible = statement(2024, { revenue: '9900', totalIncome: '1860' });
  const column = data({ totalIncomeFy2024: '18.60' });

  it('does not come back as a card or a chart point from its column', () => {
    expect(prepareStoredAmounts(column, [impossible], 84).map((c) => c.label)).not.toContain('Total Income (FY2024)');
    const point = transformFinancialDataWithMargins(column, [impossible], 84).find((r) => r.year === 'FY2024');
    expect(point).toMatchObject({ revenue: 99, totalIncome: null });
  });

  it('stays off when a part-year row of the same year holds a value', () => {
    const partYear = statement(2024, { periodEnd: '2023-09-30', revenue: null, totalIncome: '900' });
    const point = transformFinancialDataWithMargins(column, [partYear, impossible], 84).find((r) => r.year === 'FY2024');
    expect(point?.totalIncome).toBeNull();
  });
});

describe('each chart needs two points of its own', () => {
  it('draws no profit or EBITDA line from one point beside two revenue years', () => {
    const rows = transformFinancialDataWithMargins(null, [
      statement(2025, { pat: null }),
      statement(2026, { ebitda: '470' }),
    ]);
    const series = chartSeries(rows);
    expect(series.topLine).toHaveLength(2);
    expect(series.profit).toEqual([]);
    expect(series.ebitda).toEqual([]);
  });

  it('never plots total income on the revenue line', () => {
    const rows = transformFinancialDataWithMargins(null, [
      statement(2024),
      statement(2025),
      statement(2026, { revenue: null }),
    ]);
    const { topLine } = chartSeries(rows);
    expect(topLine.map((r) => r.year)).toEqual(['FY2024', 'FY2025']);
    expect(topLine.every((r) => r.totalIncome === null)).toBe(true);
  });

  it('keeps a refused full year off when only a part-year row shows the usual income ratio', () => {
    const rows = transformFinancialDataWithMargins(data({ revenueFy2024: '18.50' }), [
      statement(2024, { totalIncome: '9000' }),
      statement(2025, { periodEnd: '2024-09-30' }),
    ]);
    expect(rows.find((r) => r.year === 'FY2024')?.revenue ?? null).toBeNull();
  });

  it('plots one basis only', () => {
    const rows = transformFinancialDataWithMargins(null, [
      statement(2025),
      statement(2026, { basis: 'STANDALONE' }),
    ]);
    expect(rows.map((r) => r.year)).toEqual(['FY2025']);
  });
});

describe('total assets', () => {
  const rows = [statement(2026, { totalAssets: '6237' })];

  it('has a card while the document tables are off, and none while they print it', () => {
    const labels = (on: boolean) => prepareStoredAmounts(data({ totalAssets: '62.37' }), rows, 84, on).map((c) => c.label);
    expect(labels(false)).toContain('Total Assets');
    expect(labels(true)).not.toContain('Total Assets');
  });
});
