// OD-297: EPS and P/E on the shares after the issue, price to book, and a range for a price band.
import { describe, expect, it } from 'vitest';
import { computeValuation, type ValuationInputs, type ValuationStatement } from './valuation';

const row: ValuationStatement = {
  fiscalYear: 2026, basis: 'RESTATED', periodEnd: '2026-03-31', isConsolidated: true, unit: 'MILLION',
  epsDiluted: null, pat: '335.11', netWorth: '1800.00', nav: '48.00',
};
// 3,75,00,000 shares before, 4,48,08,340 after; book value 1800 million / 48 = 3,75,00,000 shares.
const base: ValuationInputs = {
  priceFloor: 127,
  priceCap: 134,
  issueSize: '1000000000.00',
  sharesPreIssue: 37500000,
  sharesPostIssue: 44808340,
  printed: null,
  statements: [row],
  todayIst: '2026-09-22',
};
const run = (over: Partial<ValuationInputs> = {}, stmt: Partial<ValuationStatement> = {}) =>
  computeValuation({ ...base, statements: [{ ...row, ...stmt }], ...over });

describe('after-issue EPS and P/E (no diluted EPS stored, as the Chittorgarh fill leaves it)', () => {
  it('EPS = full-year profit / shares after the issue, P/E = price / that EPS, year and basis named', () => {
    const v = run();
    expect(v.epsAfterIssue).toBe(7.48);
    expect(v.peAfterIssue).toBe(17.92);
    expect(v.earningsYear).toBe(2026);
    expect(v.earningsBasis).toBe('restated consolidated');
    expect(v.peRatio).toBeNull();
  });
  it('reads crore and lakh units', () => {
    expect(run({}, { unit: 'CRORE', pat: '33.511', netWorth: '180', nav: '48' }).epsAfterIssue).toBe(7.48);
    expect(run({}, { unit: 'LAKH', pat: '3351.1', netWorth: '18000', nav: '48' }).epsAfterIssue).toBe(7.48);
  });
  it.each([
    ['a loss', {}, { pat: '-5' }],
    ['no unit', {}, { unit: null }],
    ['no share count', { sharesPostIssue: null }, {}],
    ['a market cap below the issue size', { issueSize: '9000000000' }, {}],
    ['a printed market cap that disagrees', { printed: { priceCap: '134', mcapAtCap: '5000000000', peAtCap: null } }, {}],
    ['fewer shares after than before', { sharesPreIssue: 50000000 }, {}],
    ['a unit misread giving a price multiple under 1', {}, { unit: 'CRORE', netWorth: null }],
    ['an EPS above the diluted EPS, which more shares cannot do', {}, { epsDiluted: '5.00' }],
    ['a diluted EPS that shows a loss', {}, { epsDiluted: '-2.00' }],
    ['a part year only', {}, { periodEnd: '2026-08-31' }],
  ] as const)('blank for %s', (_name, over, stmt) => {
    const v = run(over as Partial<ValuationInputs>, stmt as Partial<ValuationStatement>);
    expect(v.epsAfterIssue).toBeUndefined();
    expect(v.peAfterIssue).toBeUndefined();
  });
  it('a printed after-issue EPS that disagrees blanks ours', () => {
    expect(run({ printedPostEps: 9.9 }).epsAfterIssue).toBeUndefined();
    expect(run({ printedPostEps: 7.5 }).epsAfterIssue).toBe(7.48);
  });
});

describe('a price band gives a range', () => {
  it('P/E on diluted EPS and price to book run from the floor to the cap', () => {
    const v = run({}, { epsDiluted: '7.48' });
    expect(v.peRatio).toBe(17.91);
    expect(v.peRatioFloor).toBe(16.98);
    expect(v.priceToBook).toBe(2.79);
    expect(v.priceToBookFloor).toBe(2.65);
  });
  it('one price gives no range', () => {
    const v = run({ priceFloor: 134 }, { epsDiluted: '7.48' });
    expect(v.peRatioFloor).toBeUndefined();
    expect(v.priceToBookFloor).toBeUndefined();
  });
});

describe('price to book = price / net asset value per share at the last full year end', () => {
  it('is computed with its year and basis', () => {
    const v = run();
    expect(v.priceToBook).toBe(2.79);
    expect(v.bookYear).toBe(2026);
    expect(v.bookBasis).toBe('restated consolidated');
  });
  it.each([
    ['no book value per share', {}, { nav: null }],
    ['a negative book value', {}, { nav: '-4' }],
    ['no net worth to check it against', {}, { netWorth: null }],
    ['no share count to check it against', { sharesPreIssue: null }, {}],
    ['a book value that does not fit net worth / shares (bonus after year end)', { sharesPreIssue: 75000000, sharesPostIssue: 82000000 }, {}],
  ] as const)('blank for %s', (_name, over, stmt) => {
    expect(run(over as Partial<ValuationInputs>, stmt as Partial<ValuationStatement>).priceToBook).toBeUndefined();
  });
  it('blank for a loss-making year', () => {
    expect(run({}, { pat: '-5' }).priceToBook).toBeUndefined();
  });
});
