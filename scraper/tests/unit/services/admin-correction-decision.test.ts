import { describe, it, expect } from 'vitest';
import { planCorrection, type StoredIpo } from '../../../src/services/admin-correction-decision';

const maruti: StoredIpo = {
  priceRangeMin: 10, priceRangeMax: 10, issuePrice: 55, lotSize: 1000, faceValue: 10, issueSize: 453000000,
  openDate: '2022-02-03', closeDate: '2022-02-08', allotmentDate: null, listingDate: '2022-02-16',
};
const ev = 'https://www.bseindia.com/markets/MarketInfo/DispNewNoticesCirculars.aspx?page=20220215-34';
const ask = (field: string, expected: string, value: string, extra: Record<string, string> = {}, stored = maruti) =>
  planCorrection({ field, expected, value, evidence: ev, ...extra }, stored);
const refused = (r: ReturnType<typeof ask>) => (r.ok ? null : r.reason);

describe('planCorrection', () => {
  it('raises a band cap first, so the floor never passes the cap', () => {
    const r = ask('price_band', '10-10', '55-55');
    expect(r).toMatchObject({ ok: true, writes: [{ tableName: 'ipos', fieldName: 'priceRangeMax', value: 55 }, { fieldName: 'priceRangeMin', value: 55 }] });
  });

  it('lowers a band floor first and writes only the ends that change', () => {
    const stored = { ...maruti, priceRangeMin: 32, priceRangeMax: 32, issuePrice: 30 };
    expect(ask('price_band', '32-32', '30-30', {}, stored)).toMatchObject({ ok: true, writes: [{ fieldName: 'priceRangeMin' }, { fieldName: 'priceRangeMax' }] });
    const ocean = { ...maruti, priceRangeMin: 74, priceRangeMax: 74, issuePrice: 78 };
    expect(ask('price_band', '74-74', '74-78', {}, ocean)).toMatchObject({ ok: true, writes: [{ fieldName: 'priceRangeMax', value: 78 }] });
  });

  it('refuses when the stored value is not the expected one', () => {
    expect(refused(ask('lot_size', '2000', '4000'))).toMatch(/stored value is 1000/);
    expect(refused(ask('price_band', '10-12', '55-55'))).toMatch(/stored value is 10-10/);
  });

  it('refuses evidence that is not an official https page', () => {
    for (const bad of ['https://www.chittorgarh.com/x', 'http://www.bseindia.com/x', 'https://bseindia.com.evil.in/x', 'not a url']) {
      expect(refused(planCorrection({ field: 'lot_size', expected: '1000', value: '2000', evidence: bad }, maruti))).toMatch(/evidence/);
    }
    expect(planCorrection({ field: 'lot_size', expected: '1000', value: '2000', evidence: 'https://nsearchives.nseindia.com/a.pdf' }, maruti).ok).toBe(true);
  });

  it('refuses a field outside the list', () => {
    expect(refused(ask('company_name', 'a', 'b'))).toMatch(/field must be one of/);
  });

  it('refuses an impossible band', () => {
    expect(refused(ask('price_band', '10-10', '60-55'))).toMatch(/floor/);
    expect(refused(ask('price_band', '10-10', '40-55'))).toMatch(/20%/);
    expect(refused(ask('price_band', '10-10', '9-9'))).toMatch(/face value/);
    expect(refused(ask('price_band', '10-10', '57-57'))).toMatch(/issue price/);
    expect(refused(ask('price_min', '10', '11'))).toMatch(/floor/);
  });

  it('refuses an issue price outside the band and a face value above the cap', () => {
    const stored = { ...maruti, priceRangeMin: 104, priceRangeMax: 111, issuePrice: 110 };
    expect(refused(ask('issue_price', '110', '120', {}, stored))).toMatch(/inside the band/);
    expect(refused(ask('face_value', '10', '200', {}, stored))).toMatch(/face value/);
  });

  it('takes an issue size only when it fits shares times price', () => {
    const stored = { ...maruti, priceRangeMin: 55, priceRangeMax: 55 };
    expect(refused(ask('issue_size', '453000000', '110000000', {}, stored))).toMatch(/shares/);
    expect(refused(ask('issue_size', '453000000', '453000000.5', { shares: '2000000' }, stored))).toMatch(/does not fit/);
    expect(ask('issue_size', '453000000', '110000000', { shares: '2000000' }, stored)).toMatchObject({ ok: true, writes: [{ fieldName: 'issueSize', value: 110000000 }] });
  });

  it('refuses dates out of order or malformed', () => {
    expect(refused(ask('close_date', '2022-02-08', '2022-02-01'))).toMatch(/order/);
    expect(refused(ask('listing_date', '2022-02-16', '2022-02-30'))).toMatch(/date/);
    expect(ask('allotment_date', 'blank', '2022-02-11').ok).toBe(true);
  });

  it('blanks a value only with a reason', () => {
    expect(refused(ask('issue_size', '453000000', 'blank'))).toMatch(/reason/);
    expect(ask('issue_size', '453000000', 'blank', { reason: 'this is the 2026 rights issue' }))
      .toMatchObject({ ok: true, writes: [{ fieldName: 'issueSize', value: null }] });
  });

  it('refuses a change that changes nothing', () => {
    expect(refused(ask('lot_size', '1000', '1000'))).toMatch(/nothing to change/);
  });

  // Striders Impex: an old reader dropped the leading digit of 2,996.59 lakh and the value stayed.
  const striders: StoredIpo = { ...maruti, totalIncomeFy2023: 9.97, revenueFy2023: null, profitFy2023: null, ebitdaFy2023: null };

  it('corrects one year of a financial figure on financial_data', () => {
    expect(ask('total_income_fy2023', '9.97', '29.97', {}, striders))
      .toMatchObject({ ok: true, writes: [{ tableName: 'financial_data', fieldName: 'totalIncomeFy2023', value: 29.97 }] });
    expect(refused(ask('total_income_fy2023', '9.9', '29.97', {}, striders))).toMatch(/stored value is 9.97/);
  });

  it('takes a loss for profit and EBITDA only, in crore with at most two decimals', () => {
    expect(ask('profit_fy2023', 'blank', '-1.25', {}, striders)).toMatchObject({ ok: true, writes: [{ value: -1.25 }] });
    expect(refused(ask('total_income_fy2023', '9.97', '-29.97', {}, striders))).toMatch(/not a/);
    expect(refused(ask('total_income_fy2023', '9.97', '2996.593', {}, striders))).toMatch(/not a/);
  });

  it('refuses revenue or profit above the total income of the same year', () => {
    expect(refused(ask('revenue_fy2023', 'blank', '29.96', {}, striders))).toMatch(/total income/);
    expect(refused(ask('total_income_fy2023', '9.97', '1.5', {}, { ...striders, profitFy2023: 2.03 }))).toMatch(/total income/);
  });
});

describe('status, detail dates, offer split and headline ratios (row E-correct-field-more-fields)', () => {
  const evidence = 'https://www.bseindia.com/notice';
  const row: StoredIpo = {
    priceRangeMin: 63, priceRangeMax: 63, issuePrice: null, lotSize: 2000, faceValue: 10, issueSize: 9218100000,
    openDate: '2026-12-28', closeDate: '2026-12-30', allotmentDate: '2026-12-31', listingDate: '2027-01-04',
    status: 'UPCOMING', basisOfAllotmentDate: '2026-12-31', initiationOfRefundsDate: '2027-01-01',
    creditOfSharesDate: '2027-01-01', freshIssue: 6700500000, ofsIssue: 2517600000, roe: 20.28, debtToEquity: 1.67,
  };
  const plan = (field: string, expected: string, value: string, stored: StoredIpo = row, reason?: string) =>
    planCorrection({ field, expected, value, evidence, reason }, stored);

  it('sets a postponed or withdrawn status, with the undo that reverses it', () => {
    expect(plan('status', 'UPCOMING', 'POSTPONED')).toEqual({
      ok: true,
      writes: [{ tableName: 'ipos', fieldName: 'status', value: 'POSTPONED' }],
      undo: { field: 'status', expected: 'POSTPONED', value: 'UPCOMING' },
    });
  });

  it('refuses an unknown status, an emptied status and a stale expected status', () => {
    expect(plan('status', 'UPCOMING', 'CANCELLED').ok).toBe(false);
    expect(plan('status', 'UPCOMING', 'blank', row, 'why').ok).toBe(false);
    expect(plan('status', 'OPEN', 'POSTPONED').ok).toBe(false);
  });

  it('empties the three timetable dates on ipo_details', () => {
    for (const [field, column, have] of [
      ['basis_of_allotment_date', 'basisOfAllotmentDate', '2026-12-31'],
      ['refund_date', 'initiationOfRefundsDate', '2027-01-01'],
      ['credit_date', 'creditOfSharesDate', '2027-01-01'],
    ] as const) {
      expect(plan(field, have, 'blank', row, 'postponed')).toMatchObject({
        ok: true, writes: [{ tableName: 'ipo_details', fieldName: column, value: null }],
        undo: { field, expected: 'blank', value: have },
      });
    }
  });

  it('refuses a timetable date before the close date', () => {
    expect(plan('refund_date', '2027-01-01', '2026-12-29').ok).toBe(false);
  });

  it('corrects an offer for sale and fresh issue in rupees that still add up to the issue size', () => {
    expect(plan('ofs_issue', '2517600000', '2518100000')).toMatchObject({
      ok: true, writes: [{ tableName: 'ipo_details', fieldName: 'ofsIssue', value: 2518100000 }],
    });
    expect(plan('fresh_issue', '6700500000', '6700000000', { ...row, ofsIssue: 2518100000 }).ok).toBe(true);
  });

  it('refuses a split above the issue size, a crore figure typed as rupees and a stale value', () => {
    expect(plan('ofs_issue', '2517600000', '5176400000').ok).toBe(false);
    expect(plan('ofs_issue', '2517600000', '251.81', { ...row, issueSize: null }).ok).toBe(false);
    expect(plan('ofs_issue', '2517600001', '2518100000').ok).toBe(false);
  });

  it('corrects return on equity and debt to equity, and refuses to empty them', () => {
    expect(plan('roe', '20.28', '34.24')).toMatchObject({ ok: true, writes: [{ tableName: 'financial_data', fieldName: 'roe', value: 34.24 }] });
    expect(plan('debt_to_equity', '1.67', '1.92')).toMatchObject({ ok: true, writes: [{ tableName: 'financial_data', fieldName: 'debtToEquity', value: 1.92 }] });
    expect(plan('roe', '20.28', 'blank', row, 'why').ok).toBe(false);
    expect(plan('debt_to_equity', '1.67', '-1').ok).toBe(false);
    expect(plan('roe', '20.28', '1000').ok).toBe(false);
  });
});
