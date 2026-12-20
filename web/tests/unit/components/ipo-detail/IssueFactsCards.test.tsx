import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import '@testing-library/jest-dom';
import { IssueFactsCards } from '@/components/ipo-detail/IssueFactsCards';
import { IpoDetailsTiles } from '@/components/ipo-detail/IpoDetailsTiles';

const base = {
  segment: 'MAINBOARD', issueSize: 700000000, issueType: 'BOOK_BUILDING', faceValue: 10,
  freshIssueSize: 700000000, offerForSaleSize: null as number | null,
  employeeDiscount: null as number | null, exchanges: ['NSE'], isin: null as string | null,
};

describe('IssueFactsCards', () => {
  it('says fresh capital only when fresh equals the issue size, and lists the listing venue', () => {
    const { container } = render(<IssueFactsCards {...base} />);
    expect(container.textContent).toContain('Fresh capital only');
    expect(container.textContent).toContain('Listing atNSE');
  });
  it('shows employee discount and offer for sale on a mainboard issue only', () => {
    const main = render(<IssueFactsCards {...base} freshIssueSize={400000000} offerForSaleSize={300000000} employeeDiscount={9} />);
    expect(main.container.textContent).toContain('Employee discount');
    expect(main.container.textContent).toContain('Offer for sale');
    const sme = render(<IssueFactsCards {...base} segment="SME" freshIssueSize={400000000} offerForSaleSize={300000000} employeeDiscount={9} />);
    expect(sme.container.textContent).not.toContain('Employee discount');
  });
  it('does not claim a sale type when the sizes do not prove it', () => {
    const { container } = render(<IssueFactsCards {...base} freshIssueSize={400000000} />);
    expect(container.textContent).not.toContain('Sale type');
  });
});

describe('IpoDetailsTiles', () => {
  const t = { priceMin: 114, priceMax: 120, issueType: 'BOOK_BUILDING', lotSize: 1200, minRetailLots: 2, issueSize: 700000000, marketCap: null };
  it('labels a band "Price band" and a fixed price "Issue price"', () => {
    expect(render(<IpoDetailsTiles {...t} />).container.textContent).toContain('Price band₹114 to ₹120');
    const fixed = render(<IpoDetailsTiles {...t} issueType="FIXED_PRICE" priceMin={120} />);
    expect(fixed.container.textContent).toContain('Issue price₹120');
    expect(fixed.container.textContent).not.toContain('Price band');
  });
  it('works out the minimum investment from the lots rule', () => {
    expect(render(<IpoDetailsTiles {...t} />).container.textContent).toContain('₹2,88,0002 lots at ₹120');
  });
  it('shows "To be declared", never N/A, for an undeclared price', () => {
    const { container } = render(<IpoDetailsTiles {...t} priceMin={null} priceMax={null} lotSize={null} />);
    expect(container.textContent).toContain('To be declared');
    expect(container.textContent).not.toContain('N/A');
  });
});

import { BidLimitsTable } from '@/components/ipo-detail/BidLimitsTable';
import { LotDetailsSection } from '@/components/ipo-detail/LotDetailsSection';

describe('BidLimitsTable', () => {
  it('states the three ceilings from the shared constants', () => {
    const { container } = render(<BidLimitsTable />);
    expect(container.textContent).toContain('Up to ₹2 lakh');
    expect(container.textContent).toContain('₹2 lakh to ₹10 lakh');
    expect(container.textContent).toContain('Above ₹10 lakh');
  });
});

describe('LotDetailsSection retail rows', () => {
  const p = { lotSize: 35, priceRangeMin: 400, priceRangeMax: 425, faceValue: 10 };
  it('mainboard shows one "1 to 13" retail row', () => {
    const { container } = render(<LotDetailsSection {...p} mainboard minRetailLots={1} />);
    expect(container.textContent).toContain('1 to 13');
    expect(container.textContent).not.toContain('Retail (max)');
  });
  it('SME keeps a min and a max retail row with the 2-lot minimum', () => {
    const { container } = render(<LotDetailsSection {...p} lotSize={1200} priceRangeMax={120} priceRangeMin={114} minRetailLots={2} />);
    expect(container.textContent).toContain('Retail (min)');
    expect(container.textContent).toContain('Retail (max)');
  });
});
