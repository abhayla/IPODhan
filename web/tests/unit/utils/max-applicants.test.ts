import { describe, expect, it } from 'vitest';
import { maxRetailApplicants, shownRetailMaxAllottees } from '@/lib/utils/max-applicants';

// IC Electricals' and other offer documents state the rule: "the maximum number of RIIs who can be
// allotted the minimum Bid Lot will be computed by dividing the total number of Equity Shares
// available for Allotment to RIIs by the minimum Bid Lot".
describe('maxRetailApplicants', () => {
  it('divides the retail shares by the minimum application, rounding down', () => {
    expect(maxRetailApplicants({ retailShares: 1_000_050, lotSize: 100, minRetailLots: 1 })).toBe(10_000);
  });

  it('uses the two-lot minimum of an SME issue', () => {
    expect(maxRetailApplicants({ retailShares: 1_000_000, lotSize: 1600, minRetailLots: 2 })).toBe(312);
  });

  it.each([
    { retailShares: null, lotSize: 100, minRetailLots: 1 },
    { retailShares: 1_000_000, lotSize: null, minRetailLots: 1 },
    { retailShares: 1_000_000, lotSize: 100, minRetailLots: null },
    { retailShares: 0, lotSize: 100, minRetailLots: 1 },
    { retailShares: 50, lotSize: 100, minRetailLots: 1 },
  ])('stays blank when an input is missing or gives nobody: %o', (input) => {
    expect(maxRetailApplicants(input)).toBeNull();
  });
});

describe('shownRetailMaxAllottees', () => {
  const inputs = { retailShares: 1_000_000, lotSize: 100, minRetailLots: 1 };

  it('is unchanged while the switch is off', () => {
    expect(shownRetailMaxAllottees(null, inputs, undefined)).toBeNull();
    expect(shownRetailMaxAllottees(42, inputs, 'false')).toBe(42);
  });

  it('fills a blank from the calculation and keeps a stored figure', () => {
    expect(shownRetailMaxAllottees(null, inputs, 'true')).toBe(10_000);
    expect(shownRetailMaxAllottees(42, inputs, 'true')).toBe(42);
  });
});
