import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import '@testing-library/jest-dom';
import { IPODetailsTable } from '@/components/ipo-detail/IPODetailsTable';

const base = {
  issueSize: null, issueType: null, openDate: '2026-12-17', closeDate: '2026-12-21',
  allotmentDate: null, listingDate: null, priceRangeMin: 114, priceRangeMax: 120,
  lotSize: 1200, minBidQuantity: null, faceValue: 10, freshIssueSize: null, offerForSaleSize: null,
};

describe('IPODetailsTable minimum investment note', () => {
  it('SME: 2 lots x 1200 x 120 = Rs 2,88,000', () => {
    const { container } = render(<IPODetailsTable {...base} minRetailLots={2} />);
    expect(container.textContent).toContain('Minimum investment: ₹2,88,000 (2 lots)');
    expect(container.textContent).not.toContain('₹1,44,000');
  });
  it('mainboard keeps the per-lot wording', () => {
    const { container } = render(<IPODetailsTable {...base} minRetailLots={1} />);
    expect(container.textContent).toContain('Minimum investment: ₹1,44,000 per lot');
  });
  it('unverified lot count: no minimum-investment sentence', () => {
    const { container } = render(<IPODetailsTable {...base} minRetailLots={null} />);
    expect(container.textContent).not.toContain('Minimum investment');
  });
});
