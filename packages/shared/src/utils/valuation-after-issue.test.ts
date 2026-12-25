// OD-297: EPS and P/E on the shares after the issue, price to book, and a range for a price band.
import { describe, expect, it } from 'vitest';
import { computeValuation, type ValuationInputs, type ValuationStatement } from './valuation';

const row: ValuationStatement = {
  fiscalYear: 2026, basis: 'RESTATED', periodEnd: '2026-03-31', isConsolidated: true, unit: 'MILLION',
  // 335.11 / 1800 = 18.62%: the return on net worth printed for the same year.
  epsDiluted: null, pat: '335.11', netWorth: '1800.00', nav: '48.00', ronw: '18.62',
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
  // Profit 33.511m over 4,48,08,340 shares is an after-issue EPS of 0.75 at these figures.
  const small = { pat: '33.511', netWorth: '180.00', nav: '4.80' };
  it('calculates no after-issue P/E where the stored diluted EPS is under ₹1', () => {
    const v = run({}, { ...small, epsDiluted: '0.99' });
    expect(v.epsAfterIssue).toBe(0.75);
    expect(v.peAfterIssue).toBeUndefined();
  });
  it('keeps it where the diluted EPS is ₹1 or more, or none is stored', () => {
    expect(run({}, { ...small, epsDiluted: '1.00' }).peAfterIssue).toBeDefined();
    expect(run({}, small).peAfterIssue).toBeDefined();
  });
  it('a printed after-issue EPS that disagrees blanks ours', () => {
    expect(run({ printedPostEps: 9.9 }).epsAfterIssue).toBeUndefined();
    expect(run({ printedPostEps: 7.5 }).epsAfterIssue).toBe(7.48);
  });
});

describe('consolidated profit can include the minority share of subsidiaries', () => {
  // Lalbaba Engineering FY2026 (RHP): total profit 713.56 million, owners' 593.43 million, printed RoNW 28.07%,
  // diluted EPS 5.80; 11,84,98,284 shares after the issue. Total profit would read EPS 6.02; owners' is 5.01.
  const lalbaba = { pat: '713.60', netWorth: '2411.50', nav: '23.67', ronw: '28.07' };
  const over = { priceCap: 422, priceFloor: 400, sharesPreIssue: 102384540, sharesPostIssue: 118498284, issueSize: null };
  it('blank when the printed return on net worth does not come from this profit', () => {
    expect(run(over, lalbaba).epsAfterIssue).toBeUndefined();
    // Neptune Holidays FY2026: total 1.0063 crore, owners' 0.9706 crore, RoNW 3.35%.
    expect(run({ priceCap: 72, sharesPreIssue: 12986225, sharesPostIssue: 16691825, issueSize: null }, { unit: 'CRORE', pat: '1.01', netWorth: '28.96', nav: '22.30', ronw: '3.35' }).epsAfterIssue).toBeUndefined();
  });
  it('blank when nothing can show the profit is the owners', () => {
    expect(run({}, { ronw: null }).epsAfterIssue).toBeUndefined();
  });
  it('a statement not headed consolidated has no minority share', () => {
    expect(run({}, { ronw: null, isConsolidated: false }).epsAfterIssue).toBe(7.48);
  });
  it('a statement whose group or parent-only status is unknown is not taken as owners profit', () => {
    expect(run({}, { ronw: null, isConsolidated: null }).epsAfterIssue).toBeUndefined();
    expect(run({}, { ronw: null, isConsolidated: undefined }).epsAfterIssue).toBeUndefined();
  });
  it('a printed diluted EPS also catches it: more shares cannot raise EPS', () => {
    expect(run(over, { ...lalbaba, epsDiluted: '5.80' }).epsAfterIssue).toBeUndefined();
  });
  it('blank when the issue dilutes so far that total profit still reads below the diluted EPS (R-group14 B1)', () => {
    for (const sharesPostIssue of [125000000, 136000000]) {
      expect(run({ ...over, sharesPostIssue }, { ...lalbaba, epsDiluted: '5.80' }).epsAfterIssue).toBeUndefined();
    }
  });
  it('price to book uses the per-share book value and is not affected', () => {
    expect(run(over, lalbaba).priceToBook).toBe(17.83);
  });
});

describe('a price band gives a range', () => {
  it('P/E on diluted EPS and price to book run from the floor to the cap', () => {
    const v = run({}, { epsDiluted: '7.48' });
    expect(v.peRatio).toBe(17.91);
    expect(v.peRatioFloor).toBe(16.98);
    expect(v.peBasis).toBe('restated consolidated');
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
