import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { maxNiiApplicants } from '@/lib/utils/max-applicants';
import { netOfferShares } from '@/lib/ipo-detail/derived-fields';
import { CategoryReservationSection } from '@/components/ipo-detail/CategoryReservationSection';
import { IssueFactsCards } from '@/components/ipo-detail/IssueFactsCards';

// Mainboard: lot 100 at Rs 150 is Rs 15,000 a lot, so the smallest NII application is 14 lots (1,400 shares).
const mainboard = {
  niiShares: 3000000,
  rows: [{ category: 'SNII', shares: 1000000 }, { category: 'BNII', shares: 2000000 }],
  lotSize: 100, capPrice: 150, minRetailLots: 1, category: 'retail' as const,
};

describe('maxNiiApplicants', () => {
  it('divides each part by the smallest NII application, the large part too', () => {
    expect(maxNiiApplicants(mainboard)).toEqual({ small: 714, big: 1428 });
  });

  it('takes 3 lots as the smallest NII application under the SME two-lot rule', () => {
    expect(maxNiiApplicants({ niiShares: 432000, rows: [{ category: 'SNII', shares: 144000 }, { category: 'BNII', shares: 288000 }], lotSize: 1600, capPrice: 100, minRetailLots: 2, category: 'sme_individual' }))
      .toEqual({ small: 30, big: 60 });
  });

  it.each([
    ['no part is held', { rows: [] }],
    ['the parts do not make the NII count', { niiShares: 3000100 }],
    ['the parts are not one third and two thirds', { rows: [{ category: 'SNII', shares: 1500000 }, { category: 'BNII', shares: 1500000 }] }],
    ['the NII count is not held', { niiShares: null }],
    ['the price is not held', { capPrice: null }],
    ['the application rule is not verified', { category: 'unknown' as const }],
  ])('is blank when %s', (_n, over) => {
    expect(maxNiiApplicants({ ...mainboard, ...over })).toBeNull();
  });
});

describe('netOfferShares without an institutional category', () => {
  const fixedPrice = { segment: 'SME', issueShares: 1111600, issueSizeInr: 111160000, capPrice: 100, qib: null, nii: 528000, retail: 528000, anchor: null, employee: null, marketMaker: 55600 };
  it('states it when the other two categories make exactly the issue less the market maker', () => {
    expect(netOfferShares(fixedPrice)).toBe(1056000);
  });
  it('stays blank when they do not', () => {
    expect(netOfferShares({ ...fixedPrice, nii: 328000 })).toBeNull();
  });
});

describe('the reservation table and the net offer row', () => {
  const data = { qibSharesOffered: 4000000, niiSharesOffered: 3000000, retailSharesOffered: 7000000, retailMaxAllottees: 70000, employeeSharesOffered: null, anchorSharesOffered: null };

  it('shows both NII figures and says which figures we worked out', () => {
    const shown = render(<CategoryReservationSection reservationData={data} niiMaxAllottees={{ small: 714, big: 1428 }} retailWorkedOut />);
    const text = shown.container.textContent ?? '';
    expect(text).toContain('sNII 714*');
    expect(text).toContain('bNII 1,428*');
    expect(text).toContain('70,000*');
    expect(text).toContain('* Calculated by IPODhan');
    expect(text).toContain('No fixed number');
  });

  it('marks nothing when the figure is the stored one and there is no NII figure', () => {
    const text = render(<CategoryReservationSection reservationData={data} />).container.textContent ?? '';
    expect(text).toContain('70,000');
    expect(text).not.toContain('*');
  });

  // The RHP can print the net offer while leaving the category counts as dots, so their blanks prove nothing.
  it('says nothing about the net offer when there is no figure', () => {
    const facts = { segment: 'MAINBOARD', issueSize: 5000000000, issueType: null, faceValue: 2, freshIssueSize: null, offerForSaleSize: null, employeeDiscount: null, exchanges: null, isin: null };
    const shown = render(<IssueFactsCards {...facts} netOfferShares={null} />);
    expect(shown.queryByText('Net offer to public')).toBeNull();
  });
});

describe('an NII row without proven parts', () => {
  it('says the figure is not confirmed rather than N/A', () => {
    const data = { qibSharesOffered: null, niiSharesOffered: 3000000, retailSharesOffered: null, retailMaxAllottees: null, employeeSharesOffered: null, anchorSharesOffered: null };
    const text = render(<CategoryReservationSection reservationData={data} niiMaxAllottees={null} niiAllotteesUnconfirmed />).container.textContent ?? '';
    expect(text).toContain('Not confirmed yet');
  });
});
