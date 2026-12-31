import { describe, it, expect } from 'vitest';
import { planCorrection, type CorrectionRequest, type StoredIpo } from '../../../src/services/admin-correction-decision';

const maruti: StoredIpo = {
  priceRangeMin: 10, priceRangeMax: 10, issuePrice: 55, lotSize: 1000, faceValue: 10, issueSize: 453000000,
  openDate: '2022-02-03', closeDate: '2022-02-08', allotmentDate: null, listingDate: '2022-02-16',
};
const ev = 'https://www.bseindia.com/markets/MarketInfo/DispNewNoticesCirculars.aspx?page=20220215-34';
// The value rules below use old rows, so they run under a written exception; the who-may-be-corrected rule has its own block.
const allowed = { causeRow: 'E-c21', noFixReason: 'the fix is not built yet', exception: 'coordinator allows this old row' };
const ask = (field: string, expected: string, value: string, extra: Record<string, string> = {}, stored = maruti) =>
  planCorrection({ field, expected, value, evidence: ev, ...allowed, ...extra }, stored);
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
      expect(refused(ask('lot_size', '1000', '2000', { evidence: bad }))).toMatch(/proof link/);
    }
    expect(ask('lot_size', '1000', '2000', { evidence: 'https://nsearchives.nseindia.com/a.pdf' }).ok).toBe(true);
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

describe('status, detail dates, offer split (row E-correct-field-more-fields)', () => {
  const evidence = 'https://www.bseindia.com/notice';
  const row: StoredIpo = {
    priceRangeMin: 63, priceRangeMax: 63, issuePrice: null, lotSize: 2000, faceValue: 10, issueSize: 9218100000,
    openDate: '2026-12-28', closeDate: '2026-12-30', allotmentDate: '2026-12-31', listingDate: '2027-01-04',
    status: 'UPCOMING', basisOfAllotmentDate: '2026-12-31', initiationOfRefundsDate: '2027-01-01',
    creditOfSharesDate: '2027-01-01', freshIssue: 6700500000, ofsIssue: 2517600000,
  };
  const plan = (field: string, expected: string, value: string, stored: StoredIpo = row, reason?: string) =>
    planCorrection({ field, expected, value, evidence, reason, ...allowed }, stored);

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

  it('refuses return on equity and debt to equity: a saved ratio would be shown without its year', () => {
    for (const field of ['roe', 'debt_to_equity']) {
      const out = plan(field, '20.28', '34.24');
      expect(out.ok === false && out.reason, field).toMatch(/field must be one of/);
    }
  });
});

describe('one IPO is corrected only when the rule allows it (requirement 13.1, D186)', () => {
  const today = '2026-12-31';
  const evidence = 'https://www.nseindia.com/notice';
  const base: StoredIpo = {
    priceRangeMin: 100, priceRangeMax: 105, issuePrice: null, lotSize: 140, faceValue: 10, issueSize: 1050000000,
    openDate: '2026-12-30', closeDate: '2027-01-01', allotmentDate: null, listingDate: null, status: 'OPEN',
    revenueFy2024: 40, totalIncomeFy2024: 41,
  };
  const on = (openDate: string | null, closeDate: string | null, more: Partial<StoredIpo> = {}): StoredIpo => ({ ...base, openDate, closeDate, ...more });
  const req = (extra: Partial<CorrectionRequest> = {}) =>
    ({ field: 'lot_size', expected: '140', value: '142', evidence, causeRow: 'E-c21', noFixReason: 'the fix ships after the issue closes', ...extra });
  const run = (extra: Partial<CorrectionRequest> = {}, stored: StoredIpo = base) => planCorrection(req(extra), stored, today);
  const why = (r: ReturnType<typeof run>) => (r.ok ? 'ALLOWED' : r.reason);

  it('allows an open IPO, its first and last bidding day, and one opening in 1 or 2 days', () => {
    expect(why(run())).toBe('ALLOWED');
    for (const [open, close] of [['2026-12-31', '2027-01-04'], ['2026-12-28', '2026-12-31'], ['2027-01-01', '2027-01-05'], ['2027-01-02', '2027-01-06']]) {
      expect(why(run({}, on(open, close, { status: 'UPCOMING' }))), `${open}..${close}`).toBe('ALLOWED');
    }
    expect(why(run({}, on('2027-01-02', null, { status: 'UPCOMING' })))).toBe('ALLOWED');
  });

  it('refuses one opening in 3 days, a closed one, a listed one and one with no dates, saying why', () => {
    expect(why(run({}, on('2027-01-03', '2027-01-07')))).toMatch(/not open and does not open within 2 days.*2027-01-03/);
    expect(why(run({}, on('2026-12-24', '2026-12-30', { status: 'CLOSED' })))).toMatch(/not open/);
    expect(why(run({}, on('2022-02-03', '2022-02-08', { listingDate: '2022-02-16', status: 'LISTED' })))).toMatch(/listed/);
    expect(why(run({}, on(null, null, { status: 'UPCOMING' })))).toMatch(/not open/);
    expect(why(run({}, on('2026-12-30', null)))).toMatch(/not open/);
  });

  it('allows the status of a current IPO to be set to postponed or withdrawn, and back', () => {
    expect(why(run({ field: 'status', expected: 'OPEN', value: 'POSTPONED' }))).toBe('ALLOWED');
    expect(why(run({ field: 'status', expected: 'POSTPONED', value: 'OPEN' }, { ...base, status: 'POSTPONED' }))).toBe('ALLOWED');
  });

  it('judges a date correction by the stored dates or the corrected ones', () => {
    const extended = on('2026-12-24', '2026-12-29', { status: 'CLOSED' });
    expect(why(run({ field: 'close_date', expected: '2026-12-29', value: '2027-01-01' }, extended))).toBe('ALLOWED');
    const late = on('2027-01-06', '2027-01-08', { status: 'UPCOMING' });
    expect(why(run({ field: 'open_date', expected: '2027-01-06', value: '2027-01-01' }, late))).toBe('ALLOWED');
    expect(why(run({ field: 'open_date', expected: '2027-01-06', value: '2027-01-05' }, late))).toMatch(/not open/);
  });

  it('refuses a field nobody bids on: yearly figures, face value, the offer split', () => {
    expect(why(run({ field: 'profit_fy2024', expected: 'blank', value: '4' }))).toMatch(/profit_fy2024 is not a value people act on/);
    expect(why(run({ field: 'revenue_fy2024', expected: '40', value: '39' }))).toMatch(/not a value people act on/);
    expect(why(run({ field: 'face_value', expected: '10', value: '5' }))).toMatch(/not a value people act on/);
    expect(why(run({ field: 'ofs_issue', expected: 'blank', value: '100000000' }, { ...base, ofsIssue: null }))).toMatch(/not a value people act on/);
  });

  it('allows every field people act on', () => {
    for (const [field, expected, value] of [
      ['price_band', '100-105', '101-106'], ['price_min', '100', '101'], ['price_max', '105', '106'], ['issue_price', 'blank', '105'],
      ['lot_size', '140', '142'], ['open_date', '2026-12-30', '2026-12-29'], ['close_date', '2027-01-01', '2027-01-04'],
      ['allotment_date', 'blank', '2027-01-05'], ['listing_date', 'blank', '2027-01-07'], ['refund_date', 'blank', '2027-01-06'],
      ['basis_of_allotment_date', 'blank', '2027-01-05'], ['credit_date', 'blank', '2027-01-06'], ['status', 'OPEN', 'WITHDRAWN'],
    ]) expect(why(run({ field, expected, value })), field).toBe('ALLOWED');
    expect(why(run({ field: 'issue_size', expected: '1050000000', value: '1102500000', shares: '10500000' }))).toBe('ALLOWED');
  });

  it('refuses a run without a cause row, with something that is not a row id, or without the reason no fix is in time', () => {
    for (const causeRow of [undefined, '', 'none', 'see chat']) expect(why(run({ causeRow })), String(causeRow)).toMatch(/tracker row of the cause/);
    for (const causeRow of ['A7', 'B4b', 'C39', 'W13-04', 'W1-23', 'E-correct-field-more-fields']) expect(why(run({ causeRow })), causeRow).toBe('ALLOWED');
    for (const noFixReason of [undefined, '', 'urgent']) expect(why(run({ noFixReason })), String(noFixReason)).toMatch(/why no fix of the cause will be live in time/);
  });

  it('refuses a run without a proof link', () => {
    expect(why(run({ evidence: '' }))).toMatch(/proof link/);
  });

  it('lets the coordinator\'s written exception open the field and IPO limits, and nothing else', () => {
    const exception = 'coordinator 31 Dec: correct the closed page';
    const closed = on('2026-12-20', '2026-12-23', { status: 'CLOSED' });
    expect(why(run({ exception }, closed))).toBe('ALLOWED');
    expect(why(run({ field: 'profit_fy2024', expected: 'blank', value: '4', exception }, closed))).toBe('ALLOWED');
    expect(why(run({ exception: 'ok' }, closed))).toMatch(/not open/);
    expect(why(run({ exception, causeRow: '' }, closed))).toMatch(/cause/);
    expect(why(run({ exception, noFixReason: '' }, closed))).toMatch(/no fix/);
    expect(why(run({ exception, evidence: 'https://www.chittorgarh.com/x' }, closed))).toMatch(/proof link/);
  });

  it('refuses a figure typed in the wrong unit, exception or not', () => {
    const exception = 'coordinator 31 Dec: correct the closed page';
    expect(why(run({ field: 'issue_size', expected: '1050000000', value: '105', shares: '10000000' }))).toMatch(/rupees.*105/);
    expect(why(run({ field: 'ofs_issue', expected: 'blank', value: '251.81', exception }, { ...base, ofsIssue: null }))).toMatch(/rupees/);
    expect(why(run({ field: 'lot_size', expected: '140', value: '14700', exception }))).toMatch(/unit/);
    expect(why(run({ field: 'lot_size', expected: '140', value: '2' }))).toMatch(/unit/);
    expect(why(run({ field: 'price_band', expected: '100-105', value: '10000-10500' }))).toMatch(/unit/);
    expect(why(run({ field: 'profit_fy2024', expected: 'blank', value: '40000000', exception }))).toMatch(/crore/);
  });

  it('judges a typed lot even when the stored lot is already wrong', () => {
    const wrongLot = { ...base, lotSize: 14700 };
    for (const value of ['2', '1470000']) expect(why(run({ expected: '14700', value }, wrongLot)), value).toMatch(/unit/);
    expect(why(run({ expected: '14700', value: '140' }, wrongLot))).toBe('ALLOWED');
  });

  it('refuses a lot with no price to check it against, and a paise price with no lot or a wrong stored lot', () => {
    expect(why(run({ value: '14700' }, { ...base, priceRangeMin: null, priceRangeMax: null }))).toMatch(/price first/);
    const band = { field: 'price_band', expected: '100-105', value: '10000-10500' };
    expect(why(run(band, { ...base, lotSize: null }))).toMatch(/unit/);
    expect(why(run(band, { ...base, lotSize: 14700 }))).toMatch(/unit/);
    expect(why(run({ field: 'price_band', expected: '100-105', value: '101-106' }, { ...base, lotSize: null }))).toBe('ALLOWED');
  });

  it('judges a lone band floor by itself, with no cap and no issue price', () => {
    const lone = { ...base, priceRangeMin: 40, priceRangeMax: null, issuePrice: null, lotSize: 1200, faceValue: null };
    const floor = (value: string) => why(run({ field: 'price_min', expected: '40', value }, lone));
    expect(floor('4000')).toMatch(/unit/);
    expect(floor('1')).toMatch(/unit/);
    expect(floor('42')).toBe('ALLOWED');
    // A floor stored in the wrong unit can still be put right.
    expect(why(run({ field: 'price_min', expected: '4000', value: '40' }, { ...lone, priceRangeMin: 4000 }))).toBe('ALLOWED');
  });

  it('does not let a typed date open a listed or long-closed IPO', () => {
    const listed = on('2022-02-03', '2022-02-08', { status: 'LISTED' });
    const typed = { field: 'close_date', expected: '2022-02-08', value: '2027-01-01' };
    expect(why(run(typed, listed))).toMatch(/listed/);
    expect(why(run({}, { ...base, listingDate: '2026-12-31' }))).toMatch(/listed/);
    expect(why(run(typed, { ...listed, status: 'CLOSED' }))).toMatch(/not open/);
  });

  it('still corrects a band when the stored lot is the wrong-unit figure', () => {
    expect(why(run({ field: 'price_band', expected: '100-105', value: '101-106' }, { ...base, lotSize: 14700 }))).toBe('ALLOWED');
  });
});
