import { afterEach, describe, expect, it, vi } from 'vitest';
import { restatedStatementTable } from '@/components/ipo/charts/FinancialPerformanceCharts/utils';
import { documentFinancialColumns, statedReturns, withDocumentRatios } from '@/lib/ipo-detail/document-financials';

const row = (over: Record<string, unknown>) =>
  ({ fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', periodEnd: '2026-03-31', isConsolidated: true, ...over }) as never;

const ON = () => vi.stubEnv('ENABLE_DOCUMENT_FINANCIAL_TABLES', 'true');
afterEach(() => vi.unstubAllEnvs());

describe('document financial figures', () => {
  it('leaves the stored ratios alone while the switch is off', () => {
    const data = { roe: '99', preIpoEps: '5' };
    expect(withDocumentRatios(data, [row({ roe: '18.5' })])).toBe(data);
  });

  it('takes ratios from the latest full year and keeps the stored figure where the document prints none', () => {
    ON();
    const result = withDocumentRatios({ roe: '99', ronw: '98', debtToEquity: '1', preIpoEps: '5', postIpoEps: '4', marketCap: '10' }, [
      row({ fiscalYear: 2025, periodEnd: '2025-03-31', roe: '11' }),
      row({ roe: '18.50' }),
      row({ fiscalYear: 2027, periodEnd: '2026-06-30', roe: '4' }),
    ]);
    expect(result).toEqual({ roe: '18.50', ronw: '98', debtToEquity: '1', preIpoEps: '5', postIpoEps: '4', marketCap: '10' });
  });

  it('keeps a RoNW and EPS shown today when the latest document year lacks them (Encube 25.21)', () => {
    ON();
    const result = withDocumentRatios({ ronw: '25.21', preIpoEps: '10.67' }, [
      row({ fiscalYear: 2026, periodEnd: '2026-03-31', revenue: '10' }),
    ]);
    expect(result).toMatchObject({ ronw: '25.21', preIpoEps: '10.67' });
  });

  it('leaves every stored ratio alone when the document gave no full-year row', () => {
    ON();
    const data = { roe: '99', preIpoEps: '5', postIpoEps: '4', debtToEquity: '1' };
    expect(withDocumentRatios(data, [])).toBe(data);
    expect(withDocumentRatios(data, [row({ periodEnd: '2026-06-30', fiscalYear: 2027, roe: '4' })])).toBe(data);
  });

  it('shows money in crore and labels a part year by its date', () => {
    const { columns, metrics } = documentFinancialColumns([
      row({ fiscalYear: 2027, periodEnd: '2026-06-30', unit: 'MILLION', totalAssets: '3294.90' }),
      row({ totalAssets: '300.00', unit: 'CRORE' }),
      row({ fiscalYear: 2024, periodEnd: null, revenue: '1' }),
    ]);
    expect(columns.map((c) => c.label)).toEqual(['FY26', '3M Jun 2026']);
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

describe('an admin return with the document tables on (OD-102)', () => {
  const saved = { roe: { fy: null, v: 21.5 }, ronw: { fy: null, v: 17 } };

  it('keeps the admin ROE and RoNW over the computed ones, and over a missing one', () => {
    ON();
    const data = { roe: '21.50', ronw: '17.00', debtToEquity: '1', kpiPeriods: saved };
    expect(withDocumentRatios(data, [row({ roe: '18.5' })])).toMatchObject({ roe: '21.50', ronw: '17.00' });
  });

  it('keeps an admin EPS and debt to equity the document rows would blank', () => {
    ON();
    const data = {
      preIpoEps: '5.00', postIpoEps: '4.00', debtToEquity: '1.20',
      kpiPeriods: { preIpoEps: { fy: null, v: 5 }, postIpoEps: { fy: null, v: 4 }, debtToEquity: { fy: null, v: 1.2 } },
    };
    expect(withDocumentRatios(data, [row({ roe: '18.5' })])).toMatchObject({
      preIpoEps: '5.00', postIpoEps: '4.00', debtToEquity: '1.20',
    });
  });

  it('still replaces a return the admin stamp no longer matches', () => {
    ON();
    const data = { roe: '30', ronw: '17', kpiPeriods: saved };
    expect(withDocumentRatios(data, [row({ roe: '18.5', ronw: '9' })])).toMatchObject({ roe: '18.5', ronw: '17' });
  });
});

describe('returns the offer document states (E-roe-tile-blank)', () => {
  it('reads ROE and RoNW of the latest full year with its basis, with the tables switch off', () => {
    expect(
      statedReturns([row({ fiscalYear: 2025, periodEnd: '2025-03-31', roe: '11' }), row({ roe: '18.50', ronw: '0.00' }), row({ fiscalYear: 2027, periodEnd: '2026-06-30', roe: '4' })])
    ).toEqual({ roe: 18.5, ronw: 0, fiscalYear: 2026, basis: 'consolidated' });
  });

  it('never takes an older year when the latest full year states no return', () => {
    expect(statedReturns([row({ fiscalYear: 2025, periodEnd: '2025-03-31', roe: '4.45' }), row({ periodEnd: null, revenue: '10' })])).toBeNull();
  });

  it('never takes a part year, or a year whose period the document did not give', () => {
    expect(statedReturns([row({ periodEnd: '2026-09-30', roe: '9' })])).toBeNull();
    expect(statedReturns([row({ periodEnd: null, ronw: '9' })])).toBeNull();
  });
});

describe('return on net worth in the restated statements', () => {
  const year = (over: Record<string, unknown>) => row({ revenue: '10', pat: '2', netWorth: '20', ...over });
  const returns = (rows: never[]) => restatedStatementTable(rows, null, true).rows.filter((r) => /net worth \(%\)|RoNW/.test(r.label));

  it('prints the stated figure, not the worked-out one', () => {
    const [only, ...more] = returns([year({ ronw: '17.30' })]);
    expect(more).toEqual([]);
    expect(only).toMatchObject({ label: 'RoNW (%), as stated in the offer document', values: [17.3] });
  });

  it('labels a worked-out figure and never works one out for a part year', () => {
    const [only] = returns([year({}), year({ fiscalYear: 2027, periodEnd: '2026-06-30' })]);
    expect(only).toMatchObject({
      label: 'Return on net worth (%), worked out: profit after tax ÷ year-end net worth',
      values: [10, null],
    });
  });
});
