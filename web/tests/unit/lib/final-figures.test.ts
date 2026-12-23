import { describe, expect, it } from 'vitest';
import { gateFinancialData, gateStatements, type FigureEvidence } from '@ipodhan/shared/utils/final-figures';

const row = { fiscalYear: 2025, basis: 'RESTATED', unit: 'MILLION', revenue: '586.69', ebitda: '54.56', pat: '33.91' };
const receipt = (fieldName: string, value: string, docType: string, rowKey = '2025:RESTATED', tableName = 'financial_statements') =>
  ({ tableName, rowKey, fieldName, value, docType });
const evidence = (over: Partial<FigureEvidence> = {}): FigureEvidence => ({
  documentTypes: ['DRHP', 'RHP'],
  receipts: [],
  adminHeld: new Set(),
  ...over,
});

describe('final-figures: what may show as final once the final prospectus is published', () => {
  it('blanks a row with no document record (the Oswal Cables case)', () => {
    const out = gateStatements({ status: 'UPCOMING' }, [row], evidence());
    for (const rows of [out.final, out.labelled]) expect(rows[0]).toMatchObject({ revenue: null, ebitda: null, pat: null, unit: 'MILLION' });
    expect(out.draftYears).toEqual([]);
  });

  it('labels a figure only the draft printed, and never counts it as final', () => {
    const out = gateStatements({ status: 'OPEN' }, [row], evidence({ receipts: [receipt('revenue', '586.69', 'DRHP')] }));
    expect(out.final[0].revenue).toBeNull();
    expect(out.labelled[0].revenue).toBe('586.69');
    expect(out.labelled[0].pat).toBeNull();
    expect(out.draftYears).toEqual([2025]);
  });

  it('keeps a figure the final document or its advert printed with the same number', () => {
    const out = gateStatements(
      { status: 'CLOSED' },
      [row],
      evidence({ receipts: [receipt('revenue', '586.690', 'RHP'), receipt('pat', '33.91', 'PRICE_BAND_AD')] })
    );
    expect(out.final[0]).toMatchObject({ revenue: '586.69', pat: '33.91', ebitda: null });
  });

  it('does not tie a stored draft number to a final receipt carrying another number', () => {
    const out = gateStatements({ status: 'OPEN' }, [row], evidence({ receipts: [receipt('revenue', '536.26', 'RHP'), receipt('revenue', '586.69', 'DRHP')] }));
    expect(out.final[0].revenue).toBeNull();
    expect(out.draftYears).toEqual([2025]);
  });

  it('leaves everything while no final prospectus is published', () => {
    expect(gateStatements({ status: 'UPCOMING' }, [row], evidence({ documentTypes: ['DRHP'] })).final[0]).toEqual(row);
  });

  const now = new Date('2026-12-24T06:00:00Z');
  const listed = (listingDate: string | null) => ({ status: 'LISTED', listingDate });

  it('does not end at listing: the whole rule holds for 30 days', () => {
    for (const day of ['2026-12-23', '2026-11-24', null]) {
      const out = gateStatements(listed(day), [row], evidence({ receipts: [receipt('revenue', '586.69', 'DRHP')] }), now);
      expect(out.final[0]).toMatchObject({ revenue: null, pat: null });
      expect(out.draftYears).toEqual([2025]);
    }
  });

  it('after 30 days keeps the draft label and shows figures that have no record', () => {
    const old = gateStatements(listed('2026-11-23'), [row], evidence({ receipts: [receipt('revenue', '586.69', 'DRHP')] }), now);
    expect(old.final[0]).toMatchObject({ revenue: null, pat: '33.91' });
    expect(old.labelled[0]).toMatchObject({ revenue: '586.69', pat: '33.91' });
    expect(old.draftYears).toEqual([2025]);
    const data = gateFinancialData(
      listed('2026-01-05'),
      { netWorth: '23.72', eps: '8.17' },
      evidence({ receipts: [receipt('netWorth', '23.72', 'DRHP', '', 'financial_data')] }),
      now
    );
    expect(data).toEqual({ netWorth: null, eps: '8.17' });
  });

  it('leaves what an admin holds', () => {
    const held = gateStatements({ status: 'OPEN' }, [row], evidence({ adminHeld: new Set(['financial_statements.*']) }));
    expect(held.final[0]).toEqual(row);
    const data = gateFinancialData({ status: 'OPEN' }, { netWorth: '237.21', eps: '8.17' }, evidence({ adminHeld: new Set(['financial_data.eps']) }));
    expect(data).toEqual({ netWorth: null, eps: '8.17' });
  });

  it('blanks an untied financial_data figure and keeps offer terms and tied figures', () => {
    const data = gateFinancialData(
      { status: 'OPEN' },
      { revenueFy2024: '58.67', netWorth: '23.72', marketCap: '400.00', promoterHoldingPreIssue: '90.00' },
      evidence({ receipts: [receipt('netWorth', '23.72', 'RHP', '', 'financial_data'), receipt('revenueFy2024', '58.67', 'DRHP', '', 'financial_data')] })
    );
    expect(data).toEqual({ revenueFy2024: null, netWorth: '23.72', marketCap: '400.00', promoterHoldingPreIssue: '90.00' });
  });
});
