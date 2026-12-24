import { describe, expect, it } from 'vitest';
import { planZeroRepair } from '../../../scripts/repair-unread-category-zero';

const base = { id: 'r1', ipoId: 'i1', slug: 'x', segment: 'SME' };

describe('stored 0.00 categories (E-sme-sub-zero)', () => {
  it('blanks a 0.00 with no share counts and keeps a real zero', () => {
    const fixes = planZeroRepair([
      { ...base, qib_subscription: '0.00', nii_subscription: '0.00', nii_shares_offered: '44800', nii_shares_bid: '0', retail_subscription: '3.20' },
    ]);
    expect(fixes.map((f) => f.column)).toEqual(['qib_subscription']);
  });
});
