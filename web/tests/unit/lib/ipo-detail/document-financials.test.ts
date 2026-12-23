import { afterEach, describe, expect, it, vi } from 'vitest';
import { restatedStatementTable } from '@/components/ipo/charts/FinancialPerformanceCharts/utils';
import { documentFinancialColumns, withDocumentRatios } from '@/lib/ipo-detail/document-financials';

const row = (over: Record<string, unknown>) =>
  ({ fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', periodEnd: '2026-03-31', isConsolidated: true, ...over }) as never;

const ON = () => vi.stubEnv('ENABLE_DOCUMENT_FINANCIAL_TABLES', 'true');
afterEach(() => vi.unstubAllEnvs());

describe('document financial figures', () => {
  it('leaves the stored ratios alone while the switch is off', () => {
    const data = { roe: '99', preIpoEps: '5' };
    expect(withDocumentRatios(data, [row({ roe: '18.5' })])).toBe(data);
  });

  it('takes ratios from the latest full year only and blanks what the document does not print', () => {
    ON();
    const result = withDocumentRatios({ roe: '99', ronw: '98', debtToEquity: '1', preIpoEps: '5', postIpoEps: '4', marketCap: '10' }, [
      row({ fiscalYear: 2025, periodEnd: '2025-03-31', roe: '11' }),
      row({ roe: '18.50' }),
      row({ fiscalYear: 2027, periodEnd: '2026-06-30', roe: '4' }),
    ]);
    expect(result).toEqual({ roe: '18.50', ronw: null, debtToEquity: null, preIpoEps: null, postIpoEps: null, marketCap: '10' });
  });

  it('shows money in crore and labels a part year by its date', () => {
    const { columns, metrics } = documentFinancialColumns([
      row({ fiscalYear: 2027, periodEnd: '2026-06-30', unit: 'MILLION', totalAssets: '3294.90' }),
      row({ totalAssets: '300.00', unit: 'CRORE' }),
      row({ fiscalYear: 2024, periodEnd: null, revenue: '1' }),
    ]);
    expect(columns.map((c) => c.label)).toEqual(['FY26', '30 Jun 2026']);
    expect(metrics.find((m) => m.key === 'totalAssets')?.values).toEqual(['300', '329.49']);
    expect(metrics.map((m) => m.key)).toEqual(['totalAssets']);
  });
});

describe('a year that holds only document ratios', () => {
  const full = row({ fiscalYear: 2026, revenue: '10', pat: '2', netWorth: '20' });
  const ratiosOnly = row({ fiscalYear: 2027, periodEnd: '2026-06-30', roe: '4' });

  it('adds no column to the restated statements table', () => {
    expect(restatedStatementTable([full, ratiosOnly]).years.map((y) => y.fiscalYear)).toEqual([2026]);
  });
});
