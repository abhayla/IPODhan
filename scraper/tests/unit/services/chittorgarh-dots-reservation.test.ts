import { describe, it, expect } from 'vitest';
import { proveDotsReservation, type DotsContext } from '../../../src/services/chittorgarh-dots-reservation';
import type { CgIssueStructure } from '../../../src/scrapers/chittorgarh-detail-issue-structure';

// What readChittorgarhIssueStructure reads from the live pages on 24 Dec 2026:
// chittorgarh.com/ipo/atomberg-technologies-ipo/3227/ and /ipo/conceptia-technologies-ipo/3330/.
const page = (total: number, rows: Array<[string, number]>, marketMaker: number | null = null) =>
  ({ totalShares: total, marketMakerShares: marketMaker, reservation: rows.map(([category, shares]) => ({ category, shares, maxAllottees: null })) }) as unknown as CgIssueStructure;
const ATOMBERG = page(104697909, [['QIB', 78269196], ['ANCHOR', 46961517], ['NII', 15653838], ['RETAIL', 10435892], ['EMPLOYEE', 338983]]);
const CONCEPTIA = page(2601600, [['QIB', 1228800], ['ANCHOR', 736000], ['NII', 374400], ['RETAIL', 867200], ['MARKET_MAKER', 131200]], 131200);

const context = (over: Partial<DotsContext> = {}): DotsContext => ({
  printedBlank: true,
  finalProspectus: false,
  uncheckedCorrigendum: false,
  percentages: { qib: 75, nii: 15, retail: 10 },
  exchangeOffered: 57736392,
  exchangeEmployee: 338983,
  ...over,
});
const refusal = (r: ReturnType<typeof proveDotsReservation>) => ('refused' in r ? r.refused : null);

describe('proveDotsReservation', () => {
  it('fills when the categories make the exchange total and match the filing percentages', () => {
    const result = proveDotsReservation(ATOMBERG, context(), []);
    expect('columns' in result && Object.fromEntries(result.columns)).toEqual({
      qibSharesOffered: 78269196, niiSharesOffered: 15653838, retailSharesOffered: 10435892, employeeSharesOffered: 338983,
    });
  });

  it.each([
    ['the filing is not recorded as blank', { printedBlank: false }],
    ['a prospectus is on file', { finalProspectus: true }],
    ['a corrigendum is unchecked', { uncheckedCorrigendum: true }],
    ['no total is held', { exchangeOffered: null }],
    ['the exchange offers another total', { exchangeOffered: 57736393 }],
    ['the filing states no percentages', { percentages: null }],
    ['a category is off its percentage', { percentages: { qib: 50, nii: 15, retail: 35 } }],
  ])('refuses when %s', (_name, over) => {
    expect(refusal(proveDotsReservation(ATOMBERG, context(over), []))).not.toBeNull();
  });

  // The total and the percentages alone accept any employee count with the other three shifted to match.
  it('refuses an employee count neither the filing nor an exchange gives', () => {
    const shifted = page(104697909, [['QIB', 77773144], ['ANCHOR', 46961517], ['NII', 15554628], ['RETAIL', 10370137], ['EMPLOYEE', 1000000]]);
    expect(refusal(proveDotsReservation(shifted, context(), []))).toMatch(/employee shares/);
  });

  it('refuses when the filing has an employee reservation the page omits', () => {
    const omitted = page(104358926, [['QIB', 78269196], ['ANCHOR', 46961517], ['NII', 15653838], ['RETAIL', 10435892]]);
    expect(refusal(proveDotsReservation(omitted, context({ exchangeOffered: 57397409 }), ['Employee Reservation Portion(5) Up to [\u25cf] Equity Shares of face value of Rs 10 each']))).toMatch(/employee reservation/);
  });

  // 26,00,000 split 50/15/35 on the gross issue: the sums hold, but the filing reserves 1,31,200 of it.
  it('refuses a page that omits the market maker the filing reserves', () => {
    const omitted = page(2600000, [['QIB', 1300000], ['NII', 390000], ['RETAIL', 910000]]);
    const result = proveDotsReservation(omitted, context({ percentages: { qib: 50, nii: 15, retail: 35 }, exchangeOffered: 2600000, exchangeEmployee: null }), [
      'Market Maker Reservation Portion of 1,31,200 Equity Shares',
    ]);
    expect(refusal(result)).toMatch(/market maker/);
  });

  it('refuses a page that omits the employee shares an exchange offers', () => {
    const omitted = page(104358926, [['QIB', 78269196], ['ANCHOR', 46961517], ['NII', 15653838], ['RETAIL', 10435892]]);
    expect(refusal(proveDotsReservation(omitted, context({ exchangeOffered: 57397409 }), []))).toMatch(/employee reservation/);
  });

  it('refuses when the categories do not add up to the page total', () => {
    expect(refusal(proveDotsReservation({ ...ATOMBERG, totalShares: 104697910 }, context(), []))).toMatch(/add up/);
  });

  it('refuses a total the filing prints differently (Conceptia: 26,05,000 in the filing)', () => {
    const result = proveDotsReservation(CONCEPTIA, context({ percentages: { qib: 50, nii: 15, retail: 35 }, exchangeOffered: null, exchangeEmployee: null }), [
      'Market Maker Reservation Portion of 1,31,200 Equity Shares',
      'THE ISSUE\nEquity Shares Issued through Public Issue 26,05,000 Equity Shares of face value of Rs 10 each',
    ]);
    expect(refusal(result)).toMatch(/neither printed/);
  });
});
