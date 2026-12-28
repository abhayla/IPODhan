import { describe, expect, it } from 'vitest';
import { shareSplitForSale } from '@/lib/ipo-detail/issue-facts';

const legs = (fresh: string | null, ofs: string | null) => ({
  sharesAtFloor: fresh,
  sharesAtCap: fresh,
  freshSharesAtFloor: fresh,
  freshSharesAtCap: fresh,
  ofsShares: ofs,
  totalSharesAtCap: '12174046',
});

describe('shareSplitForSale', () => {
  it('blanks both legs when an offer for sale only is stored with fresh shares', () => {
    expect(shareSplitForSale(legs('12174046', '0'), 'Offer for sale only')).toEqual(legs(null, null));
  });

  it('blanks both legs when the only fresh count is in the older column', () => {
    const stored = { ...legs(null, null), sharesAtCap: '12174046' };
    expect(shareSplitForSale(stored, 'Offer for sale only').sharesAtCap).toBeNull();
  });

  it('blanks both legs when a fresh capital only issue is stored with offer for sale shares', () => {
    expect(shareSplitForSale(legs('0', '500'), 'Fresh capital only')).toEqual(legs(null, null));
  });

  it('keeps legs that agree with the sale type, and everything when the sale type is unknown', () => {
    expect(shareSplitForSale(legs('0', '12174046'), 'Offer for sale only')).toEqual(legs('0', '12174046'));
    expect(shareSplitForSale(legs('12174046', '0'), 'Fresh capital only')).toEqual(legs('12174046', '0'));
    expect(shareSplitForSale(legs('100', '200'), 'Fresh capital and offer for sale')).toEqual(legs('100', '200'));
    expect(shareSplitForSale(legs('12174046', '0'), null)).toEqual(legs('12174046', '0'));
  });
});
