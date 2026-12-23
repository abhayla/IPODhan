import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import FinancialPerformanceCharts from '@/components/ipo/charts/FinancialPerformanceCharts';
import { SubscriptionDashboard } from '@/components/ipo/charts/SubscriptionDashboard';
import { hasMinimumSubscriptionData } from '@/components/ipo/charts/SubscriptionDashboard/utils';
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

// The page shows the Subscription tab on this predicate, so it must match what the dashboard draws.
describe('Subscription tab follows what the section renders', () => {
  const snapshot = { timestamp: '2026-12-23T05:00:00Z', totalSubscription: '3.5', retailSubscription: '4', qibSubscription: '2', niiSubscription: '3' };
  it.each([
    { name: 'no snapshot', subscriptions: [] },
    { name: 'a snapshot with no figure', subscriptions: [{ timestamp: snapshot.timestamp }] },
    { name: 'a snapshot with figures', subscriptions: [snapshot] },
  ])('$name', ({ subscriptions }) => {
    const { container } = render(
      <SubscriptionDashboard subscriptions={subscriptions as never} latestSubscription={(subscriptions[0] ?? null) as never} companyName="Transline" closeDate={null} status="OPEN" />
    );
    expect(hasMinimumSubscriptionData(subscriptions as never)).toBe(container.innerHTML !== '');
  });
});
