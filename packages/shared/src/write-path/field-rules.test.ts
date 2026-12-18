import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { activeLimit, LIMIT_KEYS, checkFieldCell, parseIstDate, quoteContainsValue, rejects, validateFieldRules, type FieldRuleContext, type IpoFieldInput, type RegulatoryLimitRow } from './index';

// The limits are the rows the write_path_tables migration seeds (#1897), so a rule key or value
// shape that the code reads but the seed does not have fails here, not silently on production.
const SEED = readFileSync(resolve(__dirname, '../../../../web/drizzle/migrations/20261217185500_write_path_tables.sql'), 'utf8');
const SEED_ROW = /\('([a-z_0-9]+)','(ALL|MAINBOARD|SME)','(\{[^']*\})',(NULL|'[\d-]+'),(NULL|'[\d-]+'),(true|false),'((?:[^']|'')*)'/g;
const date = (s: string) => (s === 'NULL' ? null : s.slice(1, -1));
const LIMITS: RegulatoryLimitRow[] = [...SEED.matchAll(SEED_ROW)].map((m) => ({
  ruleKey: m[1], segment: m[2] as RegulatoryLimitRow['segment'], value: JSON.parse(m[3]),
  effectiveFrom: date(m[4]), effectiveTo: date(m[5]), verified: m[6] === 'true', source: m[7],
}));
const ctx = (segment: FieldRuleContext['segment'], limits = LIMITS): FieldRuleContext => ({ segment, limits, today: '2026-12-17' });
const codes = (input: IpoFieldInput, c: FieldRuleContext, severity?: 'REJECT' | 'FLAG') =>
  validateFieldRules(input, c).filter((i) => !severity || i.severity === severity).map((i) => i.code);

describe('regulatory limits table (D37)', () => {
  it('every rule key the validators read exists in the migration seed', () => {
    expect(LIMITS.length).toBeGreaterThan(25);
    for (const key of Object.values(LIMIT_KEYS)) expect(LIMITS.some((l) => l.ruleKey === key), key).toBe(true);
  });
  it('picks the SME row in force on the open date, not the newest', () => {
    expect(activeLimit(LIMITS, 'min_application', 'SME', '2025-01-10')?.value.value_above_inr).toBe(100000);
    expect(activeLimit(LIMITS, 'min_application', 'SME', '2026-12-10')?.value.value_above_inr).toBe(200000);
  });
  it('ignores a segment-specific row for the other board', () => {
    expect(activeLimit(LIMITS, 'ofs_max_share', 'MAINBOARD', '2026-12-10')).toBeNull();
  });
});

describe('dates', () => {
  it.each([['2026-12-17'], ['17 Dec 2026'], ['December 17, 2026'], ['17-12-2026'], ['17th December 2026']])('accepts %s', (t) => {
    expect(parseIstDate(t)).toEqual({ ok: true, iso: '2026-12-17' });
  });
  it.each([['12/11/26'], ['17 Dec'], ['Dec 2026']])('refuses %s as ambiguous', (t) => {
    expect(parseIstDate(t)).toMatchObject({ ok: false, code: 'DATE_FORMAT_AMBIGUOUS' });
  });
  it('accepts a long form and does not read a month out of other words', () => {
    expect(parseIstDate('Wednesday, December 17, 2026')).toEqual({ ok: true, iso: '2026-12-17' });
    expect(parseIstDate('summary 5, 2026')).toMatchObject({ ok: false });
    expect(quoteContainsValue('2026-03-05', 'in summary 5, 2026 the company')).toBe(false);
  });
  it('refuses 31-02-2026 as invalid', () => {
    expect(parseIstDate('31-02-2026')).toMatchObject({ ok: false, code: 'DATE_INVALID' });
  });
  it('rejects close before open and an ambiguous date', () => {
    expect(codes({ openDate: '2026-12-12', closeDate: '2026-12-10' }, ctx('MAINBOARD'), 'REJECT')).toContain('CLOSE_BEFORE_OPEN');
    expect(codes({ openDate: '12/11/26' }, ctx('MAINBOARD'), 'REJECT')).toContain('DATE_FORMAT_AMBIGUOUS');
  });
  it('rejects a 2-day issue (Mon-Tue) and flags a 12-weekday issue', () => {
    expect(codes({ openDate: '2026-12-14', closeDate: '2026-12-15' }, ctx('MAINBOARD'), 'REJECT')).toContain('OPEN_PERIOD_TOO_SHORT');
    expect(codes({ openDate: '2026-12-01', closeDate: '2026-12-16' }, ctx('MAINBOARD'), 'FLAG')).toContain('OPEN_PERIOD_TOO_LONG');
  });
  it('accepts a normal 3-day issue with T+3 listing (close Thu 17 Dec, list Tue 22 Dec)', () => {
    expect(codes({ openDate: '2026-12-15', closeDate: '2026-12-17', allotmentDate: '2026-12-18', refundDate: '2026-12-21', listingDate: '2026-12-22' }, ctx('MAINBOARD'))).toEqual([]);
  });
  it('flags (never rejects) a listing that is not T+3, and uses T+6 for an issue opened before Sep 2023', () => {
    const base = { openDate: '2026-12-15', closeDate: '2026-12-17' };
    expect(codes({ ...base, listingDate: '2026-12-21' }, ctx('MAINBOARD'), 'FLAG')).toContain('LISTING_NOT_TN');
    expect(codes({ ...base, listingDate: '2026-12-24' }, ctx('MAINBOARD'), 'REJECT')).toEqual([]);
    const old = { openDate: '2023-06-12', closeDate: '2023-06-14' }; // T+6 = Thu 22 Jun
    expect(codes({ ...old, listingDate: '2023-06-22' }, ctx('MAINBOARD'))).toEqual([]);
  });
  it('rejects refund before allotment', () => {
    expect(codes({ allotmentDate: '2026-12-18', refundDate: '2026-12-17' }, ctx('SME'), 'REJECT')).toContain('REFUND_BEFORE_ALLOTMENT');
  });
});

describe('price band (D14, D17)', () => {
  it('refuses Stanbik-style band equal to face value when the price is below face value 30 (D14)', () => {
    expect(codes({ priceMin: 10, priceMax: 10, faceValue: 30, issueType: 'FIXED_PRICE' }, ctx('SME'), 'REJECT')).toContain('FACE_VALUE_ABOVE_PRICE');
  });
  it('rejects a cap over 120% and a mainboard cap under 105%, not an SME cap under 105%', () => {
    expect(codes({ priceMin: 100, priceMax: 130 }, ctx('MAINBOARD'), 'REJECT')).toContain('BAND_CAP_OVER_120PCT');
    expect(codes({ priceMin: 100, priceMax: 102 }, ctx('MAINBOARD'), 'REJECT')).toContain('BAND_CAP_UNDER_105PCT');
    expect(codes({ priceMin: 100, priceMax: 102 }, ctx('SME'))).toEqual([]);
  });
  it('rejects one end of a band (Mehta Hitech) but accepts a lone final price as its own claim', () => {
    expect(codes({ priceMax: 120 }, ctx('MAINBOARD'), 'REJECT')).toContain('PRICE_BAND_HALF');
    expect(codes({ finalPrice: 120, issueType: 'BOOK_BUILDING' }, ctx('MAINBOARD'))).toEqual([]);
  });
  it('flags equal ends on a book-built issue and rejects a band on a fixed-price issue', () => {
    expect(codes({ priceMin: 50, priceMax: 50, issueType: 'BOOK_BUILDING' }, ctx('SME'), 'FLAG')).toContain('FIXED_PRICE_NOT_STATED');
    expect(codes({ priceMin: 50, priceMax: 55, issueType: 'FIXED_PRICE' }, ctx('SME'), 'REJECT')).toContain('ISSUE_TYPE_PRICE_MISMATCH');
  });
  it('does not hold a mainboard fixed-price issue (one price) to the 105% rule', () => {
    expect(codes({ priceMin: 100, priceMax: 100, issueType: 'FIXED_PRICE' }, ctx('MAINBOARD'))).toEqual([]);
  });
  it('an unverified limit only flags', () => {
    const soft = LIMITS.map((l) => (l.ruleKey === LIMIT_KEYS.priceBandCapMax ? { ...l, verified: false } : l));
    const found = validateFieldRules({ priceMin: 100, priceMax: 130 }, ctx('MAINBOARD', soft));
    expect(found.find((i) => i.code === 'BAND_CAP_OVER_120PCT')?.severity).toBe('FLAG');
  });
  it('checks nothing when the limits table has no row', () => {
    expect(codes({ priceMin: 100, priceMax: 400 }, ctx('MAINBOARD', []))).toEqual([]);
  });
});

describe('lot (1,785, default 100)', () => {
  it('accepts mainboard lot 1,785 at Rs 8 (Rs 14,280)', () => {
    expect(codes({ lotSize: 1785, finalPrice: 8 }, ctx('MAINBOARD'))).toEqual([]);
  });
  it('rejects a defaulted lot 100 at a Rs 600 cap (Rs 60,000) and lot 5 at Rs 600', () => {
    expect(codes({ lotSize: 100, finalPrice: 600 }, ctx('MAINBOARD'), 'REJECT')).toContain('LOT_X_PRICE_OUT_OF_RANGE');
    expect(codes({ lotSize: 5, finalPrice: 600 }, ctx('MAINBOARD'), 'REJECT')).toContain('LOT_X_PRICE_OUT_OF_RANGE');
  });
  it('rejects 1.785 as a lot, never a guessed whole number', () => {
    expect(codes({ lotSize: 1.785 }, ctx('MAINBOARD'), 'REJECT')).toContain('LOT_NOT_WHOLE_NUMBER');
  });
  it('applies the SME 2-lot, above Rs 2 lakh rule by open date', () => {
    const small = { lotSize: 1000, finalPrice: 90, openDate: '2026-12-10' }; // 2 x 90,000 = 1.8 lakh
    expect(codes(small, ctx('SME'), 'REJECT')).toContain('SME_APPLICATION_TOO_SMALL');
    expect(codes({ ...small, openDate: '2025-01-10' }, ctx('SME'), 'REJECT')).toContain('SME_APPLICATION_TOO_SMALL'); // old Rs 1 lakh rule: 90,000
    expect(codes({ lotSize: 1200, finalPrice: 90, openDate: '2025-01-10' }, ctx('SME'), 'REJECT')).toEqual([]); // 108,000 passes
    expect(codes({ ...small, lotSize: 1200 }, ctx('SME'), 'REJECT')).toEqual([]); // 2 x 108,000
  });
});

describe('size and status', () => {
  it('rejects fresh + OFS that do not add to the issue size, and SME OFS over 20%', () => {
    expect(codes({ issueSizeInr: 100e7, freshIssueInr: 60e7, ofsIssueInr: 30e7 }, ctx('MAINBOARD'), 'REJECT')).toContain('SIZE_PARTS_NOT_SUM');
    expect(codes({ issueSizeInr: 50e7, freshIssueInr: 35e7, ofsIssueInr: 15e7, openDate: '2026-12-10' }, ctx('SME'), 'REJECT')).toContain('SME_OFS_ABOVE_20PCT');
  });
  it('flags LISTED without a listing price (ruling) and rejects LISTED with a future listing date', () => {
    expect(codes({ status: 'LISTED' }, ctx('SME'))).toEqual(['STATUS_LISTED_NO_PRICE']);
    expect(codes({ status: 'LISTED', listingDate: '2026-12-22', listingPrice: 100 }, ctx('SME'), 'REJECT')).toContain('STATUS_CONTRADICTS_DATES');
  });
  it('flags an unknown board instead of applying SME or mainboard limits', () => {
    expect(codes({ lotSize: 100, finalPrice: 600 }, ctx(null))).toEqual(['SEGMENT_UNKNOWN']);
  });
  it('lists only rejects through the rejects helper', () => {
    expect(rejects(validateFieldRules({ priceMin: 100, priceMax: 130 }, ctx('MAINBOARD'))).map((i) => i.code)).toEqual(['BAND_CAP_OVER_120PCT']);
  });
});

describe('W1 follow-ups: trailing zeros and date quotes', () => {
  it('accepts 42.5 against "42.50" and 1785 against "1785.00"', () => {
    expect(quoteContainsValue(42.5, 'Price Rs 42.50 per share')).toBe(true);
    expect(quoteContainsValue(1785, 'Lot of 1785.00 shares')).toBe(true);
  });
  it('still rejects a cut-off number and 1.785 from 1,785', () => {
    expect(quoteContainsValue(178, 'Lot of 1785.00 shares')).toBe(false);
    expect(quoteContainsValue(1.785, 'Lot of 1,785 shares')).toBe(false);
    expect(quoteContainsValue(4.25, 'Price Rs 42.50')).toBe(false);
  });
  it('checks that a date value is printed in the quote', () => {
    const cell = (quote: string) => ({ status: 'STATED' as const, value: '2026-12-17', quote, page: 3 });
    expect(checkFieldCell('close_date', cell('Issue closes on December 17, 2026'))).toBeNull();
    expect(checkFieldCell('close_date', cell('Issue closes on 18 Dec 2026'))?.code).toBe('VALUE_NOT_IN_QUOTE');
  });
});

describe('W3b: month words', () => {
  it.each([['decided 17, 2026'], ['17 decided 2026'], ['marked 5, 2026'], ['5 junior 2026'], ['17 Decx 2026']])('does not read a month in %s', (t) => {
    expect(parseIstDate(t)).toMatchObject({ ok: false });
    expect(quoteContainsValue('2026-12-17', t)).toBe(false);
  });
  it.each([['17 Sept 2026', '2026-09-17'], ['17 sep. 2026', '2026-09-17'], ['June 5, 2026', '2026-06-05'], ['5 Jul 2026', '2026-07-05'], ['17 DECEMBER 2026', '2026-12-17']])(
    'still reads %s',
    (t, iso) => {
      expect(parseIstDate(t)).toEqual({ ok: true, iso });
    },
  );
  it('keeps trailing-zero numbers matching and cut-offs rejected', () => {
    expect(quoteContainsValue(42.5, 'Rs 42.50')).toBe(true);
    expect(quoteContainsValue(100, 'Rs 1,000')).toBe(false);
  });
});

describe('W3c: yes/no value quote check', () => {
  const cell = (value: boolean, quote: string) => ({ status: 'STATED' as const, value, quote, page: 12 });
  it.each([
    'The Company has undertaken a Pre-IPO Placement of 1,200,000 Equity Shares aggregating to Rs. 500 million',
    'Our Company has, prior to filing this Prospectus, completed a Pre-IPO Placement of Equity Shares',
    'The Company has undertaken a Pre-IPO Placement of Equity Shares and will list them, if any, on the Stock Exchanges',
    'Pre-IPO Placement was completed on 5 March 2026, shall not exceed 20% of the Fresh Issue',
  ])('accepts true for: %s', (q) => {
    expect(checkFieldCell('pre_ipo_placement', cell(true, q))).toBeNull();
  });
  it.each([
    'The Company has not undertaken a pre-IPO placement',
    'Our Company has not undertaken any Pre-IPO Placement of Equity Shares',
    'No Pre-IPO Placement is proposed for the Issue',
    'Pre-IPO Placement: Not applicable',
    'Our Company has made no Pre-IPO Placement',
    'Our Company has issued bonus Equity Shares and has not undertaken any Pre-IPO Placement',
    'The Equity Shares allotted pursuant to the Pre-IPO Placement, if undertaken, shall be subject to lock-in',
    'No. of Equity Shares offered 1,785,000',
    'The Company has not completed a Pre-IPO Placement',
    'Our Company has not concluded its Pre-IPO Placement',
    'The Company may consider a Pre-IPO Placement of up to Rs. 500 million',
    'Fresh Issue of up to Rs. 4,000 million, subject to reduction by a Pre-IPO Placement of up to Rs. 800 million',
    'No Pre-IPO Placement has been undertaken',
    'No\nPre-IPO Placement has been undertaken',
    'No Pre-IPO\nPlacement has been undertaken',
    'No Pre-IPO Placement was undertaken by the Company',
    'There is nil Pre-IPO Placement was completed',
    'Neither a Pre-IPO Placement has been undertaken nor is proposed',
    'The Company has never undertaken a Pre-IPO Placement',
  ])('refuses true for: %s', (q) => {
    expect(checkFieldCell('pre_ipo_placement', cell(true, q))?.code).toBe('VALUE_NOT_IN_QUOTE');
  });
  it.each([
    'The Company has not undertaken a pre-IPO placement',
    'Our Company has not undertaken any Pre-IPO Placement of Equity Shares',
    'Fresh Issue of up to Rs. 4,000 million, subject to reduction by a Pre-IPO Placement of up to Rs. 800 million',
    'Our Company has made no Pre-IPO Placement',
    'The Company has not completed a Pre-IPO Placement',
    'Our Company has issued bonus Equity Shares and has not undertaken any Pre-IPO Placement',
    'The Equity Shares allotted pursuant to the Pre-IPO Placement, if undertaken, shall be subject to lock-in',
  ])('accepts false for: %s', (q) => {
    expect(checkFieldCell('pre_ipo_placement', cell(false, q))).toBeNull();
  });
  it('accepts true when an earlier sentence, an abbreviation or a later clause holds the negation', () => {
    const q1 = 'Our Company has not issued bonus shares. The Company has undertaken a Pre-IPO Placement of Equity Shares';
    const q2 = 'No. of Equity Shares 1,785,000; the Company has undertaken a Pre-IPO Placement';
    expect(checkFieldCell('pre_ipo_placement', cell(true, q1))).toBeNull();
    expect(checkFieldCell('pre_ipo_placement', cell(true, q2))).toBeNull();
  });
  it.each([
    'In addition to not more than 50% of the Net Issue to QIBs, our Company has undertaken a Pre-IPO Placement of 1,000,000 Equity Shares',
    'Without a Pre-IPO Placement having been undertaken, the Company has undertaken a Pre-IPO Placement',
  ])('refuses both values when a negation is not tied to the cue: %s', (q) => {
    expect(checkFieldCell('pre_ipo_placement', cell(true, q))?.code).toBe('VALUE_NOT_IN_QUOTE');
    expect(checkFieldCell('pre_ipo_placement', cell(false, q))?.code).toBe('VALUE_NOT_IN_QUOTE');
  });
  it('treats a footnote line as its own statement', () => {
    const q = '... there is no guarantee that our Company may proceed with the Offer.\n(3) Our Company has undertaken a Pre-IPO Placement of Equity Shares';
    expect(checkFieldCell('pre_ipo_placement', cell(true, q))).toBeNull();
    expect(checkFieldCell('pre_ipo_placement', cell(false, q))?.code).toBe('VALUE_NOT_IN_QUOTE');
  });
  it.each([
    'There is no guarantee (1) our Company has undertaken a Pre-IPO Placement of Equity Shares',
    'There is no guarantee (a) that our Company has undertaken a Pre-IPO Placement of Equity Shares',
    'We do not assure you that (i) our Company has undertaken a Pre-IPO Placement of Equity Shares',
  ])('does not split a sentence at a mid-sentence marker, so neither value is read: %s', (q) => {
    expect(checkFieldCell('pre_ipo_placement', cell(true, q))?.code).toBe('VALUE_NOT_IN_QUOTE');
    expect(checkFieldCell('pre_ipo_placement', cell(false, q))?.code).toBe('VALUE_NOT_IN_QUOTE');
  });
  it.each([
    '(1) Our Company has not issued bonus shares; (2) our Company has undertaken a Pre-IPO Placement of Equity Shares',
    'There is no guarantee of listing. (1) Our Company has undertaken a Pre-IPO Placement of Equity Shares',
    '(1) There is no assurance of allotment. (2) Our Company has undertaken a Pre-IPO Placement of Equity Shares',
    'Nil. (3) Our Company has undertaken a Pre-IPO Placement of Equity Shares',
  ])('still starts a statement at a numbered marker after a boundary: %s', (q) => {
    expect(checkFieldCell('pre_ipo_placement', cell(true, q))).toBeNull();
  });
  it.each([
    'There is no assurance, i.e. (1) our Company has undertaken a Pre-IPO Placement of Equity Shares',
    'There is no assurance, i.e. (a) our Company has undertaken a Pre-IPO Placement of Equity Shares',
    'There is no assurance of listing. (a) Our Company has undertaken a Pre-IPO Placement of Equity Shares',
    'Nil.(3) Our Company has undertaken a Pre-IPO Placement of Equity Shares',
  ])('fails closed when an abbreviation, a letter marker or a missing space hides the boundary: %s', (q) => {
    expect(checkFieldCell('pre_ipo_placement', cell(true, q))?.code).toBe('VALUE_NOT_IN_QUOTE');
  });
  it('reads a numbered clause that holds the negation on the cue', () => {
    expect(checkFieldCell('pre_ipo_placement', cell(false, '(1) No Pre-IPO Placement has been undertaken'))).toBeNull();
    expect(checkFieldCell('pre_ipo_placement', cell(true, '(1) No Pre-IPO Placement has been undertaken'))?.code).toBe('VALUE_NOT_IN_QUOTE');
  });
  it('accepts false when the negation sits directly on the cue', () => {
    expect(checkFieldCell('pre_ipo_placement', cell(false, 'No Pre-IPO Placement has been undertaken'))).toBeNull();
  });
  it('refuses false on a completed cue or without the label', () => {
    expect(checkFieldCell('pre_ipo_placement', cell(false, 'The Company has undertaken a Pre-IPO Placement'))?.code).toBe('VALUE_NOT_IN_QUOTE');
    expect(checkFieldCell('pre_ipo_placement', cell(false, 'Issue closes on 5 March 2026'))?.code).toBe('VALUE_NOT_IN_QUOTE');
  });
  it('reads the drizzle key the live doors pass (preIpoPlacement)', () => {
    expect(checkFieldCell('preIpoPlacement', cell(true, 'Issue closes on 5 March 2026'))?.code).toBe('VALUE_NOT_IN_QUOTE');
    expect(checkFieldCell('preIpoPlacement', cell(true, 'The Company has undertaken a Pre-IPO Placement'))).toBeNull();
  });
  it('never refuses a number because its quote has "No." or "not"', () => {
    expect(checkFieldCell('lot_size', { status: 'STATED', value: 1785, quote: 'No. of Equity Shares per lot 1,785', page: 3 })).toBeNull();
    expect(checkFieldCell('qib_pct', { status: 'STATED', value: 20, quote: 'shall not exceed 20% of the Issue', page: 3 })).toBeNull();
  });
  it('keeps accepting a boolean for a field with no rule', () => {
    expect(quoteContainsValue(true, 'anything', 'some_other_flag')).toBe(true);
  });
});
