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
    const out = gateStatements('UPCOMING', [row], evidence());
    for (const rows of [out.final, out.labelled]) expect(rows[0]).toMatchObject({ revenue: null, ebitda: null, pat: null, unit: 'MILLION' });
    expect(out.draftYears).toEqual([]);
  });

  it('labels a figure only the draft printed, and never counts it as final', () => {
    const out = gateStatements('OPEN', [row], evidence({ receipts: [receipt('revenue', '586.69', 'DRHP')] }));
    expect(out.final[0].revenue).toBeNull();
    expect(out.labelled[0].revenue).toBe('586.69');
    expect(out.labelled[0].pat).toBeNull();
    expect(out.draftYears).toEqual([2025]);
  });

  it('keeps a figure the final document or its advert printed with the same number', () => {
    const out = gateStatements(
      'CLOSED',
      [row],
      evidence({ receipts: [receipt('revenue', '586.690', 'RHP'), receipt('pat', '33.91', 'PRICE_BAND_AD')] })
    );
    expect(out.final[0]).toMatchObject({ revenue: '586.69', pat: '33.91', ebitda: null });
  });

  it('does not tie a stored draft number to a final receipt carrying another number', () => {
    const out = gateStatements('OPEN', [row], evidence({ receipts: [receipt('revenue', '536.26', 'RHP'), receipt('revenue', '586.69', 'DRHP')] }));
    expect(out.final[0].revenue).toBeNull();
    expect(out.draftYears).toEqual([2025]);
  });

  it('leaves everything while no final prospectus is published, and on listed IPOs', () => {
    expect(gateStatements('UPCOMING', [row], evidence({ documentTypes: ['DRHP'] })).final[0]).toEqual(row);
    expect(gateStatements('LISTED', [row], evidence()).final[0]).toEqual(row);
  });

  it('leaves what an admin holds', () => {
    const held = gateStatements('OPEN', [row], evidence({ adminHeld: new Set(['financial_statements.*']) }));
    expect(held.final[0]).toEqual(row);
    const data = gateFinancialData('OPEN', { netWorth: '237.21', eps: '8.17' }, evidence({ adminHeld: new Set(['financial_data.eps']) }));
    expect(data).toEqual({ netWorth: null, eps: '8.17' });
  });

  it('blanks an untied financial_data figure and keeps offer terms and tied figures', () => {
    const data = gateFinancialData(
      'OPEN',
      { revenueFy2024: '58.67', netWorth: '23.72', marketCap: '400.00', promoterHoldingPreIssue: '90.00' },
      evidence({ receipts: [receipt('netWorth', '23.72', 'RHP', '', 'financial_data'), receipt('revenueFy2024', '58.67', 'DRHP', '', 'financial_data')] })
    );
    expect(data).toEqual({ revenueFy2024: null, netWorth: '23.72', marketCap: '400.00', promoterHoldingPreIssue: '90.00' });
  });
});
