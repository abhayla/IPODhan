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

describe('final-figures: what may show once the IPO has its final document (OD-281, OD-287)', () => {
  it('blanks a row with no document record (the Oswal Cables case)', () => {
    const out = gateStatements({ status: 'UPCOMING' }, [row], evidence());
    expect(out[0]).toMatchObject({ revenue: null, ebitda: null, pat: null, unit: 'MILLION' });
  });

  it('blanks a figure only the draft printed: an older year and a net worth the final did not give', () => {
    const fy23 = { fiscalYear: 2023, basis: 'RESTATED', revenue: '410.00', netWorth: '90.00' };
    const receipts = [receipt('revenue', '410.00', 'DRHP', '2023:RESTATED'), receipt('netWorth', '90.00', 'DRHP', '2023:RESTATED')];
    expect(gateStatements({ status: 'OPEN' }, [fy23], evidence({ receipts }))[0]).toMatchObject({ revenue: null, netWorth: null });
  });

  it('keeps a figure the final document, its advert or another document printed with the same number', () => {
    const out = gateStatements(
      { status: 'CLOSED' },
      [row],
      evidence({
        receipts: [receipt('revenue', '586.690', 'RHP'), receipt('pat', '33.91', 'PRICE_BAND_AD'), receipt('ebitda', '54.56', 'ADDENDUM')],
      })
    );
    expect(out[0]).toMatchObject({ revenue: '586.69', pat: '33.91', ebitda: '54.56' });
  });

  it('does not tie a stored draft number to a final receipt carrying another number', () => {
    const receipts = [receipt('revenue', '536.26', 'RHP'), receipt('revenue', '586.69', 'DRHP')];
    expect(gateStatements({ status: 'OPEN' }, [row], evidence({ receipts }))[0].revenue).toBeNull();
  });

  it('leaves everything while the IPO has no final document', () => {
    for (const status of ['UPCOMING', 'OPEN', 'LISTED']) {
      expect(gateStatements({ status }, [row], evidence({ documentTypes: ['DRHP'] }))[0]).toEqual(row);
    }
  });

  const now = new Date('2026-12-24T06:00:00Z');
  const listed = (listingDate: string | null) => ({ status: 'LISTED', listingDate });

  it('does not end at listing: figures with no record stay blank for 30 days', () => {
    for (const day of ['2026-12-23', '2026-11-24', null]) {
      expect(gateStatements(listed(day), [row], evidence(), now)[0]).toMatchObject({ revenue: null, pat: null });
    }
  });

  it('after 30 days blanks only what a record shows to be a draft figure', () => {
    const old = gateStatements(listed('2026-11-23'), [row], evidence({ receipts: [receipt('revenue', '586.69', 'DRHP')] }), now);
    expect(old[0]).toMatchObject({ revenue: null, pat: '33.91' });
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
    expect(held[0]).toEqual(row);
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

  it('compares numbers as the column holds them, with no margin (W6)', () => {
    const shown = (stored: string, printed: string) =>
      gateStatements({ status: 'OPEN' }, [{ fiscalYear: 2025, basis: 'RESTATED', pat: stored }], evidence({ receipts: [receipt('pat', printed, 'RHP')] }))[0].pat;
    expect(shown('12.34', '12.345')).toBeNull(); // the column would hold 12.35
    expect(shown('12.34', '12.335001')).toBe('12.34');
    expect(shown('12.34', '12.335')).toBe('12.34'); // half rounds away from zero, as Postgres numeric does
    expect(shown('-12.34', '-12.335')).toBe('-12.34');
    expect(shown('1.01', '1.005')).toBe('1.01');
    expect(shown('586.69', '586.694999')).toBe('586.69');
    expect(shown('586.69', '586.695')).toBeNull();
    expect(shown('12.00', '12')).toBe('12.00');
    expect(shown('0.00', '-0.004')).toBe('0.00');
    expect(shown('0.00', '')).toBeNull();
    expect(shown('1234567890123456.00', '1234567890123455')).toBeNull();
  });
});

describe('a checked fill number a document record contradicts (E-cg-fill-draft-conflict)', () => {
  const mark = (value: string) => [{ tableName: 'financial_statements', rowKey: '2025:RESTATED', fieldName: 'pat', value }];
  const stored = { fiscalYear: 2025, basis: 'RESTATED', pat: '110.00' };

  it('is blank while a non-draft record holds another number, however old the listing', () => {
    const contradicted = evidence({ receipts: [receipt('pat', '100.00', 'DRHP'), receipt('pat', '120.00', 'RHP')], checkedFills: mark('110.00') });
    expect(gateStatements({ status: 'CLOSED' }, [stored], contradicted)[0].pat).toBeNull();
    expect(gateStatements({ status: 'LISTED', listingDate: '2026-01-05' }, [stored], contradicted, new Date('2026-12-24T06:00:00Z'))[0].pat).toBeNull();
  });

  it('shows where no record holds another number, or one prints the same', () => {
    expect(gateStatements({ status: 'CLOSED' }, [stored], evidence({ checkedFills: mark('110.00') }))[0].pat).toBe('110.00');
    const agreed = evidence({ receipts: [receipt('pat', '110.00', 'RHP')], checkedFills: mark('110.00') });
    expect(gateStatements({ status: 'CLOSED' }, [stored], agreed)[0].pat).toBe('110.00');
  });
});
