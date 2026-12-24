/** E-ratio-cards-hidden-one-year: a finance value the record holds is on the page, with its year where one is stored. */
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import FinancialPerformanceCharts from '@/components/ipo/charts/FinancialPerformanceCharts';
import {
  hasMinimumFinancialData,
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
