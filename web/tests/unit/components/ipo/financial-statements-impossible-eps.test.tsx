import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import FinancialPerformanceCharts from '@/components/ipo/charts/FinancialPerformanceCharts';

// Oswal Cables as production stored it on 2026-12-22 (restated, ₹ million).
const statements = [
  ['2023', '3373.72', '3382.80', '111.95', '521.05'],
  ['2024', '4929.53', '5044.56', '267.40', '789.52'],
  ['2025', '6354.66', '6388.96', '297.72', '1085.80'],
].map(([fy, revenue, totalIncome, pat, netWorth]) => ({
  fiscalYear: Number(fy), basis: 'RESTATED', unit: 'MILLION', revenue, totalIncome, ebitda: null, pat, netWorth,
  epsBasic: '189000000.00', epsDiluted: '189000000.00', opCashFlow: null, dscr: null, rentExpense: null,
}));

describe('financial statements table never prints an impossible EPS', () => {
  it('shows no share count, and keeps profit and net worth', () => {
    const { container } = render(
      <FinancialPerformanceCharts financialData={null} companyName="Oswal Cables" status="UPCOMING" statements={statements} priceCap={106} />
    );
    const text = container.textContent ?? '';
    expect(text).not.toContain('18,90,00,000');
    expect(text).not.toContain('Basic EPS');
    expect(text).toContain('29.77');
    expect(text).toContain('108.58');
  });

  it('marks a single blanked year as not available beside its good neighbours', () => {
    const mixed = statements.map((s, i) => ({ ...s, epsBasic: i === 0 ? s.epsBasic : '1.58' }));
    const { getByText } = render(
      <FinancialPerformanceCharts financialData={null} companyName="Oswal Cables" status="UPCOMING" statements={mixed} priceCap={106} />
    );
    const row = getByText('Basic EPS (₹)').closest('tr')!;
    expect([...row.querySelectorAll('td')].map((td) => td.textContent)).toEqual(['Basic EPS (₹)', 'Not available', '1.58', '1.58']);
  });
});
