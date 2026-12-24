import { describe, expect, it } from 'vitest';
import { computeValuation, type ValuationInputs } from './valuation';

// Adroit Industries: 4,48,08,340 shares after the issue, cap Rs 134, advert prints Rs 6,004.32 million
// and a P/E of 17.91 on FY2026 diluted EPS of Rs 7.48.
const adroit: ValuationInputs = {
  priceCap: 134,
  issueSize: '1000000000.00',
  sharesPostIssue: 44808340,
  printed: { priceCap: '134.00', mcapAtCap: '6004320000.00', peAtCap: '17.91' },
  statements: [
    { fiscalYear: 2026, basis: 'RESTATED', periodEnd: null, epsDiluted: '7.48', pat: '335.11' },
    { fiscalYear: 2025, basis: 'RESTATED', periodEnd: null, epsDiluted: '6.20', pat: '270.00' },
  ],
  todayIst: '2026-09-22',
};

describe('computeValuation (D51, OD-284)', () => {
  it('market cap is shares after the issue x upper price, P/E is upper price / diluted EPS', () => {
    expect(computeValuation(adroit)).toEqual({ marketCapCr: 600.43, peRatio: 17.91, peFiscalYear: 2026, peBasis: 'restated' });
  });
  it('refuses a market cap below the issue size, even when the printed figure agrees', () => {
    // Aastha Spintex on production, 24 Dec 2026: Rs 60.03 crore against a Rs 170 crore fresh issue.
    const aastha: ValuationInputs = {
      priceCap: 136,
      issueSize: '1700000000.00',
      sharesPostIssue: 4413971,
      printed: { priceCap: '136.00', mcapAtCap: '600300000.00', peAtCap: null },
      statements: [],
      todayIst: '2026-12-24',
    };
    expect(computeValuation(aastha).marketCapCr).toBeNull();
    expect(computeValuation({ ...aastha, printed: null }).marketCapCr).toBeNull();
  });
  it('allows a market cap equal to the issue size, and computes when the issue size is unknown', () => {
    expect(computeValuation({ ...adroit, issueSize: '6004317560' }).marketCapCr).toBe(600.43);
    expect(computeValuation({ ...adroit, issueSize: null }).marketCapCr).toBe(600.43);
  });
  it('blank when the printed market cap or P/E disagrees', () => {
    expect(computeValuation({ ...adroit, printed: { priceCap: '134', mcapAtCap: '5645850000', peAtCap: '17.91' } }).marketCapCr).toBeNull();
    expect(computeValuation({ ...adroit, printed: { priceCap: '134', mcapAtCap: '6004320000', peAtCap: '12.00' } }).peRatio).toBeNull();
  });
  it('computes without a printed figure to compare', () => {
    expect(computeValuation({ ...adroit, printed: null })).toEqual({ marketCapCr: 600.43, peRatio: 17.91, peFiscalYear: 2026, peBasis: 'restated' });
  });
  it('no share count or no price: no market cap, never a stored one', () => {
    expect(computeValuation({ ...adroit, sharesPostIssue: null }).marketCapCr).toBeNull();
    expect(computeValuation({ ...adroit, priceCap: null })).toEqual({ marketCapCr: null, peRatio: null });
  });
  it('no P/E for a loss, by EPS or by profit', () => {
    for (const [epsDiluted, pat] of [['-11081.00', '-5'], ['7.48', '-1'], ['0', '0']]) {
      const statements = [{ fiscalYear: 2026, basis: 'RESTATED', periodEnd: null, epsDiluted, pat }];
      expect(computeValuation({ ...adroit, printed: null, statements }).peRatio).toBeNull();
    }
  });
  it('a part year is never used or annualised: the last full year is', () => {
    const stub = { fiscalYear: 2027, basis: 'RESTATED', periodEnd: '2026-08-31', epsDiluted: '3.00', pat: '100' };
    expect(computeValuation({ ...adroit, statements: [stub, ...adroit.statements] }).peRatio).toBe(17.91);
    // A year that has not ended is a part year even with no period end stored.
    const open = { ...stub, periodEnd: null };
    expect(computeValuation({ ...adroit, statements: [open, ...adroit.statements] }).peRatio).toBe(17.91);
    expect(computeValuation({ ...adroit, printed: null, statements: [stub] }).peRatio).toBeNull();
  });
  it('no EPS for the latest full year: blank, never an older year', () => {
    const statements = [{ fiscalYear: 2026, basis: 'RESTATED', periodEnd: null, epsDiluted: null, pat: '335' }, adroit.statements[1]];
    expect(computeValuation({ ...adroit, printed: null, statements }).peRatio).toBeNull();
  });
});

describe('computeValuation earnings sanity', () => {
  it('leaves P/E blank when the stored diluted EPS is above the issue price', () => {
    const out = computeValuation({
      priceCap: 134,
      issueSize: null,
      sharesPostIssue: null,
      printed: null,
      statements: [{ fiscalYear: 2026, basis: 'RESTATED', periodEnd: null, epsDiluted: '44808', pat: '100' }],
      todayIst: '2026-12-23',
    });
    expect(out.peRatio).toBeNull();
  });
});
