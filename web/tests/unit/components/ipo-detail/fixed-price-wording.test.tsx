import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LotDetailsSection } from '@/components/ipo-detail/LotDetailsSection';
import { ValuationSection } from '@/components/ipo/ValuationSection';
import { buildIpoFaq } from '@/lib/seo/ipo-faq';

// A fixed-price SME offer has two application parts, one price and no floor or cap (Maharaja Polyfab
// prospectus, "The Offer"): the page must not word it as a book-built issue.
const lot = { lotSize: 1600, priceRangeMin: 84, priceRangeMax: 84, faceValue: 10, minRetailLots: 2, category: 'sme_individual' as const };

describe('fixed-price offer wording', () => {
  it('shows the individual row and one row for other applicants, with no S-HNI or B-HNI', () => {
    const { container } = render(<LotDetailsSection {...lot} fixedPrice />);
    const rows = [...container.querySelectorAll('tbody tr')].map((r) => r.textContent);
    expect(rows).toEqual(['Individual investor23,200₹2,68,800', 'Other applicants (min)34,800₹4,03,200']);
    expect(container.textContent).toContain('at issue price');
    expect(container.textContent).not.toMatch(/HNI|upper band|NII/);
  });

  it('keeps the four rows for a book-built issue', () => {
    const { container } = render(<LotDetailsSection {...lot} priceRangeMin={80} />);
    expect(container.querySelectorAll('tbody tr')).toHaveLength(4);
    expect(container.textContent).toContain('at upper band');
  });

  it('values the offer in one issue-price column', () => {
    const valuation = { pricingEvent: 'PROSPECTUS', priceFloor: '84', priceCap: '84', mcapAtFloor: '1500000000', mcapAtCap: '1500000000' } as never;
    render(<ValuationSection valuation={valuation} faceValue={10} fixedPrice />);
    expect(screen.getByText('Valuation at the issue price')).toBeTruthy();
    expect(screen.getByText('At issue price (₹84)')).toBeTruthy();
    expect(screen.queryByText(/At floor|At cap|price band/)).toBeNull();
  });

  it('asks for the issue price, not the price band', () => {
    const items = buildIpoFaq({
      companyName: 'X', status: 'OPEN', openDate: null, closeDate: null, allotmentDate: null, listingDate: null,
      priceRangeMin: 84, priceRangeMax: 84, lotSize: 1600, retailMinLots: 2, category: 'sme_individual',
      fixedPrice: true, registrarName: null, upiCutoffTime: null,
    });
    const text = items.map((i) => `${i.question} ${i.answer}`).join(' ');
    expect(text).toContain('What is the issue price of the X IPO?');
    expect(text).not.toMatch(/price band|non-institutional/);
  });
});
