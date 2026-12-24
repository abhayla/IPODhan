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
  const striders: StoredIpo = { ...maruti, totalIncomeFy2023: 9.97, totalIncomeFy2024: 41.77, revenueFy2023: null, profitFy2023: null, ebitdaFy2023: null };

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

  // Review R-2199-W1: a figure copied from the filing in lakh is 100 times the crore figure.
  it('refuses a lakh figure typed as crore, against the stored income of the other years', () => {
    expect(refused(ask('total_income_fy2023', '9.97', '2996.59', {}, striders))).toMatch(/impossible size/);
    expect(refused(ask('revenue_fy2023', 'blank', '2996.42', {}, { ...striders, totalIncomeFy2023: null }))).toMatch(/impossible size/);
    expect(refused(ask('total_income_fy2023', '9.97', '0.29', {}, striders))).toMatch(/impossible size/);
  });

  it('refuses EBITDA or profit above the income, and a loss far beyond it', () => {
    expect(refused(ask('ebitda_fy2023', 'blank', '500', {}, striders))).toMatch(/total income/);
    expect(refused(ask('profit_fy2022', 'blank', '203', {}, striders))).toMatch(/impossible size/);
    expect(refused(ask('profit_fy2023', 'blank', '-203', {}, striders))).toMatch(/impossible size/);
    expect(ask('ebitda_fy2023', 'blank', '3.1', {}, striders).ok).toBe(true);
    expect(ask('profit_fy2023', 'blank', '-25', {}, striders).ok).toBe(true);
  });

  it('refuses a figure when nothing stored can vouch for its size, but still blanks it', () => {
    const alone = { ...striders, totalIncomeFy2024: null };
    expect(refused(ask('total_income_fy2023', '9.97', '29.97', {}, alone))).toMatch(/nothing stored/);
    expect(ask('total_income_fy2023', '9.97', 'blank', { reason: 'misread' }, alone).ok).toBe(true);
  });

  it('accepts a figure that fits any stored year, so one wrong neighbour does not block the repair', () => {
    expect(ask('total_income_fy2023', '9.97', '29.97', {}, { ...striders, totalIncomeFy2022: 2500 }).ok).toBe(true);
  });
});

