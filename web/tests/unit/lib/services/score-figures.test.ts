/**
 * E-score-inputs-missing: the score reads the figures the IPO page shows: the offer document's statements,
 * the P/E worked out when read (OD-284) and the ratios as the page resolves them. A stored P/E never scores.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', async () => ({ getDb: vi.fn(), ...(await vi.importActual<object>('@ipodhan/shared/db/schema')) }));

import { currentScore } from '@/lib/services/ipo-current-score';
import { scoreFigures } from '@/lib/services/score-figures';
import type { IPODataBundle } from '@/lib/services/ipo-scoring-realtime';

const NOW = new Date('2026-12-23T09:45:00Z');

const year = (fiscalYear: number, over: Record<string, unknown> = {}) => ({
  fiscalYear, basis: 'RESTATED', unit: 'MILLION', periodEnd: null,
  revenue: null, totalIncome: null, pat: null, netWorth: null, epsBasic: null, epsDiluted: null, opCashFlow: null,
  ...over,
});

const statements = [
  year(2025, { revenue: '2000.00', pat: '150.00', epsDiluted: '6.00' }),
  year(2026, { revenue: '2600.00', pat: '300.00', epsDiluted: '10.00' }),
];

// A return prints only with the full year it was proven for (E-kpi-part-year-return).
const proven = (roe: string) => ({ roe, kpiPeriods: { roe: { fy: 2026, v: Number(roe) } } });

const bundle = (over: Record<string, unknown> = {}) =>
  ({
    ipo: { id: 'x', status: 'OPEN', closeDate: '2026-12-24', issueSize: '350000000', priceRangeMax: 200, segment: 'MAINBOARD' },
    financial: proven('18'),
    industryPe: null,
    statements,
    valuationRows: [],
    latestSubscription: { timestamp: new Date('2026-12-23T09:33:06Z'), totalSubscription: '12', qibSubscription: '11' },
    ...over,
  }) as unknown as IPODataBundle;

describe('score inputs are the page figures', () => {
  it('revenue and profit come from the statements, the P/E is computed from the latest full-year EPS', () => {
    expect(scoreFigures(bundle(), NOW)).toEqual({
      revenuePrior: 200, revenueLatest: 260, profitLatest: 30, roe: 18, peRatio: 20,
    });
    const r = currentScore(bundle(), NOW);
    expect(r.missing).toEqual([]);
    // revenue +30% = 0.7, margin 11.54% = 0.7, ROE 18 = 0.8, P/E 20 against 20 = 1.
    expect(r.components).toMatchObject({ financialStrength: 2.2, valuation: 1 });
  });

  it('a stored P/E never scores (OD-284): with no EPS the P/E is missing', () => {
    const noEps = statements.map((s) => ({ ...s, epsDiluted: null }));
    expect(currentScore(bundle({ statements: noEps, financial: { ...proven('18'), peRatio: '20' } }), NOW).missing).toEqual(['peRatio']);
  });

  it('a printed P/E that contradicts the computed one blanks it', () => {
    const valuationRows = [{ pricingEvent: 'PROSPECTUS', peAtCap: '35.00' }];
    expect(currentScore(bundle({ valuationRows }), NOW).missing).toEqual(['peRatio']);
  });

  it('a part-year period is not a year: neither revenue nor P/E is read from it', () => {
    const rows = [...statements, year(2027, { periodEnd: '2026-09-30', revenue: '9000.00', pat: '900.00', epsDiluted: '50.00' })];
    expect(scoreFigures(bundle({ statements: rows }), NOW)).toMatchObject({ revenueLatest: 260, peRatio: 20 });
  });

  it('a return with no proven full year does not print, so it does not score', () => {
    expect(scoreFigures(bundle({ financial: { roe: '18' } }), NOW).roe).toBeNull();
  });

  it('the return the offer document states wins over the stored one, as on the tiles (E-roe-tile-blank)', () => {
    const rows = [statements[0], { ...statements[1], periodEnd: '2026-03-31', roe: '22.00' }];
    expect(scoreFigures(bundle({ statements: rows }), NOW).roe).toBe(22);
  });

  it('two years that are not consecutive give no growth', () => {
    const rows = [year(2023, { revenue: '1000.00', pat: '50.00' }), statements[1]];
    expect(currentScore(bundle({ statements: rows }), NOW).missing).toEqual(['revenue']);
  });

  it('a figure the shared check refuses does not score', () => {
    const rows = [statements[0], { ...statements[1], epsDiluted: '900.00' }];
    expect(scoreFigures(bundle({ statements: rows }), NOW).peRatio).toBeNull();
  });

  it('with no statement pair, the two years the page charts from financial_data are used', () => {
    const financial = { ...proven('18'), revenueFy2023: '100', revenueFy2024: '150', profitFy2024: '15' };
    expect(scoreFigures(bundle({ statements: [], financial }), NOW)).toEqual({
      revenuePrior: 100, revenueLatest: 150, profitLatest: 15, roe: 18, peRatio: null,
    });
  });
});
