import { describe, expect, it } from 'vitest';
import { anchorFingerprint, isSecondSiteAnchor } from './chittorgarh-fill';

const row = { bidDate: '2026-12-18', totalSharesOffered: 2500000, totalAmountRaised: '20.25', investorList: null };

describe('isSecondSiteAnchor', () => {
  it('is true only while the stored figures are the ones the fill marked', () => {
    const mark = anchorFingerprint(row);
    expect(isSecondSiteAnchor(row, mark)).toBe(true);
    expect(isSecondSiteAnchor({ ...row, totalAmountRaised: '20.30' }, mark)).toBe(false);
    expect(isSecondSiteAnchor(row, undefined)).toBe(false);
  });
  it('is false once the exchange report has given the investor list', () => {
    const listed = { ...row, investorList: [{ name: 'A', type: 'FII', shares: 1, amount: 1, percentOfIssue: 1 }] };
    expect(isSecondSiteAnchor(listed, anchorFingerprint(row))).toBe(false);
  });
});
