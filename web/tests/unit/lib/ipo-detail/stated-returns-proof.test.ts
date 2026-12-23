import { describe, expect, it } from 'vitest';
import { withProvenReturns } from '@ipodhan/shared/utils/stated-returns';
import { statedReturns } from '@/lib/ipo-detail/document-financials';
import { restatedStatementTable } from '@/components/ipo/charts/FinancialPerformanceCharts/utils';

const row = (over: Record<string, unknown>) =>
  ({ fiscalYear: 2025, basis: 'RESTATED', unit: 'CRORE', periodEnd: '2025-03-31', isConsolidated: true, revenue: '10', pat: '2', netWorth: '20', roe: null, ronw: null, ...over }) as never;
const proof = (fieldName: string, value: string, rowKey = '2025:RESTATED') => ({ rowKey, fieldName, value });

// Integris Medtech: the older reader stored FY25 ROE 4.45 from a pro forma table (restated 5.35).
describe('a stored return with no proof from the current reader (E-roe-tile-blank)', () => {
  const stored = [row({ roe: '4.45', ronw: '4.45' })];

  it('reaches neither the tiles nor the statements table', () => {
    const rows = withProvenReturns(stored, []);
    expect(statedReturns(rows)).toBeNull();
    const table = restatedStatementTable(rows);
    expect(table.rows.some((r) => r.label.includes('as stated'))).toBe(false);
  });

  it('stays blank when the re-read printed another figure, year or field', () => {
    const rows = withProvenReturns(stored, [proof('roe', '5.35'), proof('roe', '4.45', '2026:RESTATED'), proof('debtToEquity', '4.45')]);
    expect(statedReturns(rows)).toBeNull();
  });

  it('shows once the current reader prints the stored figure', () => {
    expect(statedReturns(withProvenReturns([row({ roe: '5.35' })], [proof('roe', '5.350')]))).toMatchObject({ roe: 5.35, ronw: null });
  });
});
