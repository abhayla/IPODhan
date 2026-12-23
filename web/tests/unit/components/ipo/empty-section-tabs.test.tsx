import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import FinancialPerformanceCharts from '@/components/ipo/charts/FinancialPerformanceCharts';
import { hasFinancialsContent } from '@/components/ipo/charts/FinancialPerformanceCharts/utils';

const year = (fiscalYear: number, over: Record<string, string | null> = {}) => ({
  fiscalYear, basis: 'RESTATED', unit: 'MILLION', revenue: null, totalIncome: null, ebitda: null, pat: null,
  netWorth: null, epsBasic: null, epsDiluted: null, opCashFlow: null, dscr: null, rentExpense: null, ...over,
});

const cases = [
  { name: 'no data at all', data: null, statements: [] },
  // A cash flow with nothing to size it by is blanked, which empties the whole table.
  { name: 'every statement figure refused by the sanity check', data: null, statements: [year(2024, { opCashFlow: '900.00' }), year(2025, { opCashFlow: '1200.00' })] },
  { name: 'a financial_data row with one year only and no statements', data: { revenueFy2024: '150' }, statements: [] },
  { name: 'statements with real figures', data: null, statements: [year(2025, { revenue: '6354.66', pat: '297.72' })] },
  { name: 'two years of chart data', data: { revenueFy2023: '100', revenueFy2024: '150' }, statements: [] },
];

describe('Financials tab follows what the section renders', () => {
  it.each(cases)('$name', ({ data, statements }) => {
    const { container } = render(
      <FinancialPerformanceCharts financialData={data as never} companyName="Transline" status="UPCOMING" statements={statements} priceCap={106} />
    );
    expect(hasFinancialsContent(data as never, statements, 106)).toBe(container.textContent !== '');
    // Never an empty shell either.
    if (container.textContent === '') expect(container.innerHTML).toBe('');
  });

  it('is false when every figure is refused', () => {
    expect(hasFinancialsContent(null, cases[1].statements, 106)).toBe(false);
  });
});
