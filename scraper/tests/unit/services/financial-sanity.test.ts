/**
 * Impossible or contradicting financial figures (tracker E-doc-eps-share-count).
 * Numbers are the ones production served on 2026-12-22.
 */
import { describe, it, expect } from 'vitest';
import { sanitizeStatementRows, sanitizeFinancialRatios } from '@ipodhan/shared/utils/financial-sanity';

const oswal = {
  unit: 'MILLION', fiscalYear: 2025, revenue: '6354.66', totalIncome: '6388.96', pat: '297.72',
  netWorth: '1085.80', epsBasic: '189000000.00', epsDiluted: '189000000.00',
};

describe('sanitizeStatementRows', () => {
  it('blanks the Oswal share count read as EPS and keeps every other figure', () => {
    const { rows, dropped } = sanitizeStatementRows([oswal], { priceCap: 106 });
    expect(rows[0]).toEqual({ ...oswal, epsBasic: null, epsDiluted: null });
    expect(dropped.map((d) => d.field)).toEqual(['epsBasic', 'epsDiluted']);
  });

  it('keeps the right Oswal EPS', () => {
    const good = { ...oswal, epsBasic: '1.58', epsDiluted: '1.58' };
    expect(sanitizeStatementRows([good], { priceCap: 106 }).rows[0]).toEqual(good);
  });

  it('blanks an EPS above the issue price (lcc-projects 1825 against 146, atomberg -6756.84 against 127)', () => {
    for (const [eps, cap] of [['1825.00', 146], ['-6756.84', 127]] as const) {
      const row = { ...oswal, pat: null, epsBasic: eps, epsDiluted: null };
      expect(sanitizeStatementRows([row], { priceCap: cap }).rows[0].epsBasic).toBeNull();
    }
  });

  it('without a price band still blanks an EPS that implies under 10,000 shares', () => {
    const row = { ...oswal, epsBasic: '99000.00', epsDiluted: null };
    expect(sanitizeStatementRows([row], {}).rows[0].epsBasic).toBeNull();
  });

  it('blanks an EPS whose sign contradicts the profit', () => {
    const row = { ...oswal, epsBasic: '-1.58', epsDiluted: null };
    expect(sanitizeStatementRows([row], { priceCap: 106 }).rows[0].epsBasic).toBeNull();
  });

  it('blanks a net worth that the income figures contradict (anjali-labtech: profit 200.92 Cr, net worth 21.6 Cr is kept at 9x, 1.96 Cr is not)', () => {
    const row = { unit: 'CRORE', revenue: '223.19', totalIncome: '227.86', pat: '90.06', netWorth: '1.96' };
    expect(sanitizeStatementRows([row], {}).rows[0]).toEqual({ ...row, netWorth: null });
  });

  it('blanks profit and net worth when no income figure says which is wrong (fusion-klassroom)', () => {
    const row = { unit: 'CRORE', revenue: null, totalIncome: null, pat: '3120.26', netWorth: '10.03' };
    expect(sanitizeStatementRows([row], {}).rows[0]).toEqual({ ...row, pat: null, netWorth: null });
  });

  it('blanks a net worth over 100 times the income (rays-of-belief 11936.86 Cr on 30.76 Cr)', () => {
    const row = { unit: 'CRORE', revenue: null, totalIncome: '30.76', pat: null, netWorth: '11936.86' };
    expect(sanitizeStatementRows([row], {}).rows[0].netWorth).toBeNull();
  });

  it('blanks a total income far below revenue (coreintegra 16.3 against 515.15)', () => {
    const row = { unit: 'CRORE', revenue: '515.15', totalIncome: '16.30', pat: '4.51', netWorth: '27.41' };
    expect(sanitizeStatementRows([row], {}).rows[0]).toEqual({ ...row, totalIncome: null });
  });

  it('leaves an ordinary loss-making year alone', () => {
    const row = { unit: 'CRORE', revenue: '796.98', totalIncome: '825.93', pat: '-199.08', netWorth: '40.00', epsBasic: '-6.00' };
    expect(sanitizeStatementRows([row], { priceCap: 127 }).rows[0]).toEqual(row);
  });
});

describe('sanitizeFinancialRatios', () => {
  it('blanks an impossible EPS or return and keeps the rest', () => {
    const fd = { eps: '-6756.84', preIpoEps: '5.10', postIpoEps: '1825.00', ronw: '21.49', roe: '765.00', peRatio: '20.00' };
    expect(sanitizeFinancialRatios(fd, { priceCap: 127 })).toEqual({
      eps: null, preIpoEps: '5.10', postIpoEps: null, ronw: '21.49', roe: null, peRatio: '20.00',
    });
  });

  it('blanks a net worth the profit or income contradicts (anjali-labtech, rays-of-belief)', () => {
    expect(sanitizeFinancialRatios({ netWorth: '21.60', profitFy2024: '90.06', totalIncomeFy2024: '227.86' }, {})!.netWorth).toBeNull();
    expect(sanitizeFinancialRatios({ netWorth: '12102.08', totalIncomeFy2024: '30.76' }, {})!.netWorth).toBeNull();
    expect(sanitizeFinancialRatios({ netWorth: '270.18', profitFy2024: '36.26', totalIncomeFy2024: '1021.53' }, {})!.netWorth).toBe('270.18');
  });

  it('blanks the net worth that the statement check refused (ardee: 29.25 Cr against a 84.68 Cr profit)', () => {
    const statements = [{ fiscalYear: 2026, unit: 'MILLION', totalIncome: '11688.8', pat: '846.8', netWorth: '292.5' }];
    expect(sanitizeFinancialRatios({ netWorth: '29.25', profitFy2024: '8.95' }, { statements })!.netWorth).toBeNull();
    expect(sanitizeFinancialRatios({ netWorth: '147.38' }, { statements })!.netWorth).toBe('147.38');
  });

  it('passes null through', () => {
    expect(sanitizeFinancialRatios(null, {})).toBeNull();
  });
});

// E-fin-cashflow-wrong: rows as https://ipodhan.com/ipos/<slug> printed them on 2026-12-23, in crore.
const cr = (fiscalYear: number, figures: Record<string, string | null>) => ({ unit: 'CRORE', fiscalYear, ...figures });
const column = (rows: Array<Record<string, unknown>>, field: string) => rows.map((r) => r[field] ?? null);

describe('operating cash flow has to be in proportion to the company', () => {
  it('blanks the whole series when there is no revenue or profit to size it (transline 2,65,870; skyways 640, RHP says 113.6)', () => {
    for (const series of [['0.10', '265870.00', '0.50'], ['640.00', '0.01', '9.67']]) {
      const { rows, dropped } = sanitizeStatementRows(series.map((v, i) => cr(2024 + i, { opCashFlow: v })), {});
      expect(column(rows, 'opCashFlow')).toEqual([null, null, null]);
      expect(dropped.map((d) => d.field)).toEqual(['opCashFlow', 'opCashFlow', 'opCashFlow']);
    }
  });

  it('blanks the whole series when one year is out of all proportion to revenue (ksh: years read as money)', () => {
    const { rows } = sanitizeStatementRows(
      [
        cr(2023, { revenue: '1049.46', totalIncome: '1056.60', opCashFlow: '202520242023.00' }),
        cr(2024, { revenue: '1382.82', totalIncome: '1390.50', opCashFlow: '0.50' }),
      ],
      {}
    );
    expect(column(rows, 'opCashFlow')).toEqual([null, null]);
    expect(column(rows, 'revenue')).toEqual(['1049.46', '1382.82']);
  });

  it('keeps a lender whose cash flow is several times its income, and compares across units', () => {
    const { rows } = sanitizeStatementRows(
      [cr(2025, { revenue: '100.00', opCashFlow: '-850.00' }), { unit: 'MILLION', fiscalYear: 2024, pat: '10.00', opCashFlow: '-4000.00' }],
      {}
    );
    expect(column(rows, 'opCashFlow')).toEqual(['-850.00', '-4000.00']);
  });

  it('blanks a year that has no revenue or profit of its own, even beside years that do', () => {
    const rows = [cr(2024, { opCashFlow: '640.00' }), cr(2025, { revenue: '2812.90', opCashFlow: '2.01' })];
    expect(column(sanitizeStatementRows(rows, {}).rows, 'opCashFlow')).toEqual([null, '2.01']);
  });

  it('sizes against profit, or against another row for the same year, when the row carries no revenue', () => {
    expect(column(sanitizeStatementRows([cr(2025, { pat: '2.00', opCashFlow: '28.10' })], {}).rows, 'opCashFlow')).toEqual(['28.10']);
    const sized = sanitizeStatementRows([cr(2025, { opCashFlow: '28.10' })], { scaleRows: [cr(2025, { revenue: '1188.49' })] });
    expect(column(sized.rows, 'opCashFlow')).toEqual(['28.10']);
  });
});

describe('total income far above revenue in one year only', () => {
  it('blanks both for that year (atomberg FY2026: 1,293.77 read as 293.77)', () => {
    const { rows } = sanitizeStatementRows(
      [
        cr(2025, { revenue: '959.51', totalIncome: '1000.65', pat: '-117.41' }),
        cr(2026, { revenue: '293.77', totalIncome: '1324.03', pat: '-148.88' }),
      ],
      {}
    );
    expect(column(rows, 'revenue')).toEqual(['959.51', null]);
    expect(column(rows, 'totalIncome')).toEqual(['1000.65', null]);
    expect(column(rows, 'pat')).toEqual(['-117.41', '-148.88']);
  });

  it('leaves a company whose other income is large every year', () => {
    const rows = [cr(2024, { revenue: '2.00', totalIncome: '9.00' }), cr(2025, { revenue: '3.00', totalIncome: '11.00' })];
    expect(sanitizeStatementRows(rows, {}).dropped).toEqual([]);
  });
});
