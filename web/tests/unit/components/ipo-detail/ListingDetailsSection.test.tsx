import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ListingDetailsSection } from '@/components/ipo-detail/ListingDetailsSection';

// Fibe, 17 Dec 2026: opened 175.10 (below the 179 issue price), closed 193.00 (above it).
const props = {
  listingDate: '2026-12-17', symbol: 'FIBE', issuePrice: 179, listingPrice: 175.1, listingGainPercent: -2.18,
  listingOpenPrice: 175.1, listingClosePrice: 193,
};

describe('ListingDetailsSection wording (listing price = opening price)', () => {
  it('names the listing price as the opening price and shows the close beside it', () => {
    const { container } = render(<ListingDetailsSection {...props} />);
    expect(screen.getByText('opening price on listing day')).toBeInTheDocument();
    expect(screen.getByText('Listing Day Close')).toBeInTheDocument();
    expect(container.textContent).toContain('₹175.10');
    expect(container.textContent).toContain('The stock opened below the issue price');
    expect(container.textContent).not.toContain('opened above the issue price');
  });
  it('says at the issue price when it opened exactly there', () => {
    const { container } = render(<ListingDetailsSection {...props} listingPrice={179} listingGainPercent={0} />);
    expect(container.textContent).toContain('The stock opened at the issue price');
    expect(container.textContent).not.toContain('losses');
  });
});
