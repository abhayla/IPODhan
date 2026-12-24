import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import FinancialPerformanceCharts from '@/components/ipo/charts/FinancialPerformanceCharts';
import { KPIHighlightSection } from '@/components/ipo-detail/KPIHighlightSection';
import { documentFinancialColumns } from '@/lib/ipo-detail/document-financials';
import { hideUnprovenPeriodFigures } from '@ipodhan/shared/utils/kpi-period';

// Oswal Cables on staging, 2026-12-24: FY2027 is the six months to 30 September 2026 (₹ crore).
const row = (fiscalYear: number, periodEnd: string | null, totalIncome: string, pat: string, over: object = {}) => ({
  fiscalYear, periodEnd, basis: 'RESTATED', unit: 'CRORE', revenue: null, totalIncome, ebitda: null, pat,
  netWorth: '100.00', epsBasic: null, epsDiluted: null, opCashFlow: null, dscr: '1.50', rentExpense: null, ...over,
});
const statements = [row(2027, '2026-09-30', '657.11', '44.23'), row(2026, '2026-03-31', '626.46', '28.93')];
const headers = (table: Element) => [...table.querySelectorAll('thead th')].map((th) => th.textContent);

describe('a half year is never labelled as a financial year', () => {
  it('statements table: the six months column says so', () => {
    const { container } = render(
      <FinancialPerformanceCharts financialData={null} companyName="Oswal Cables" status="UPCOMING" statements={statements} priceCap={106} />
    );
    expect(headers(container.querySelector('table')!)).toEqual(['Metric', 'FY2026', '6M Sep 2026']);
  });

  it('statements table: a row with no period end for an unended year is not shown', () => {
    const { container } = render(
      <FinancialPerformanceCharts financialData={null} companyName="X" status="UPCOMING"
        statements={[row(2099, null, '999.00', '9.00'), statements[1]]} priceCap={106} />
    );
    expect(headers(container.querySelector('table')!)).toEqual(['Metric', 'FY2026']);
    expect(container.textContent).not.toContain('999');
  });

  it('KPI "other reported metrics" table', () => {
    const { container } = render(<KPIHighlightSection financialData={null} statements={statements} />);
    expect(headers(container.querySelector('table')!)).toEqual(['Metric', 'FY2026', '6M Sep 2026']);
  });

  it('KPI concentration figure of an unended year', () => {
    const { container } = render(
      <KPIHighlightSection financialData={null} concentrationKpis={[{ label: 'Top 10 customers', valuePct: 40, fiscalYear: 2099 }]} />
    );
    expect(container.textContent).toContain('(part of FY2099)');
  });

  it('document figures table', () => {
    const rows = statements.map((s) => ({ ...s, roe: '10', isConsolidated: true })) as never;
    expect(documentFinancialColumns(rows).columns.map((c) => c.label)).toEqual(['FY26', '6M Sep 2026']);
  });

  it('a return or EPS stamped with a year that has not ended is hidden', () => {
    const out = hideUnprovenPeriodFigures({
      ronw: '24.00', eps: '2.00',
      kpiPeriods: { ronw: { fy: 2099, v: 24 }, eps: { fy: 2026, v: 2 } },
    });
    expect(out?.ronw).toBeNull();
    expect(out?.eps).toBe('2.00');
  });

  it('a return stamped with a year its statement row shows as a part year stays hidden after that year ends', () => {
    const out = hideUnprovenPeriodFigures(
      { ronw: '24.00', kpiPeriods: { ronw: { fy: 2020, v: 24 } } },
      [{ fiscalYear: 2020, periodEnd: '2019-09-30' }]
    );
    expect(out?.ronw).toBeNull();
  });

  it('a return matching only an unended-year row with no period end is hidden', () => {
    const out = hideUnprovenPeriodFigures({ ronw: '24.00' }, [{ fiscalYear: 2099, ronw: '24.00' }]);
    expect(out?.ronw).toBeNull();
  });
});
