import { describe, expect, it } from 'vitest';
import { aboutShares, expectedShares, type ExpectedSharesInput } from '@/lib/ipo-detail/expected-shares';

// Figures of real filings (24 Dec 2026): the printed count is what the final prospectus or RHP gives.
const base: ExpectedSharesInput = {
  issueSize: 399_600_000, freshIssue: 379_200_000, offerForSale: null, upperPrice: 100, marketMakerShares: 204_000,
  preIssueShares: 10_099_899, postIssueShares: null, employeeDiscount: null, employeeShares: null, preIpoPlacement: false,
};

describe('share counts worked out at the upper price (D105)', () => {
  it('adds the market maker part when the issue size shows the fresh issue leaves it out', () => {
    expect(expectedShares(base)).toEqual({ fresh: 3_996_000, afterIssue: 14_095_899, price: 100 });
  });

  it('does not add it when the parts already make the issue size', () => {
    expect(expectedShares({ ...base, freshIssue: 399_600_000 })?.afterIssue).toBe(14_095_899);
  });

  it('adds an offer for sale to the issue size, never to the shares after the issue', () => {
    const meta = expectedShares({ ...base, issueSize: 161_800_000, freshIssue: 121_400_000, offerForSale: 32_300_000, upperPrice: 77, marketMakerShares: 105_600, preIssueShares: 6_272_004 });
    expect(Math.abs((meta?.afterIssue ?? 0) - 7_953_604) / 7_953_604).toBeLessThan(0.001);
  });

  it('stays blank where it cannot be right', () => {
    expect(expectedShares({ ...base, postIssueShares: 14_095_899 })).toBeNull();
    expect(expectedShares({ ...base, employeeDiscount: 25 })).toBeNull();
    expect(expectedShares({ ...base, employeeShares: 50_000 })).toBeNull();
    expect(expectedShares({ ...base, preIpoPlacement: true })).toBeNull();
    expect(expectedShares({ ...base, marketMakerShares: null })).toBeNull();
    expect(expectedShares({ ...base, upperPrice: null })).toBeNull();
    expect(expectedShares({ ...base, freshIssue: null })).toBeNull();
  });

  it('is written as a rounded figure', () => {
    expect(aboutShares(11_500_000)).toBe('about 1.15 crore');
    expect(aboutShares(3_996_000)).toBe('about 39.96 lakh');
  });
});
