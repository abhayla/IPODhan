import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { individualCategory, retailMinLots } from '@ipodhan/shared/utils/retail-min-lots';
import { LotDetailsSection } from '@/components/ipo-detail/LotDetailsSection';
import { CategoryReservationSection } from '@/components/ipo-detail/CategoryReservationSection';
import { minInvestColumn } from '@/components/listing/ListingIndexClient';
import { computeBidTiers } from '@/lib/utils/bid-tiers';
import { buildIpoFaq } from '@/lib/seo/ipo-faq';
import { buildInShort, type InShortInput } from '@/lib/ipo-detail/in-short';

// The two SME rows of regulatory_limits, as seeded.
const base = { ruleKey: 'min_application', segment: 'SME' as const, verified: true, source: 'ICDR reg 267' };
const rows = [
  { ...base, value: { min_lots: 2, value_above_inr: 200000 }, effectiveFrom: '2025-03-08', effectiveTo: null },
  { ...base, value: { value_above_inr: 100000 }, effectiveFrom: null, effectiveTo: '2025-03-08' },
];
// Conceptia Technologies (SME, opens 28 Dec 2026): lot 1,600, cap Rs 81.
const conceptia = { lot: 1600, cap: 81, openDate: '2026-12-28' };
// Maruti Interior Products (SME, opened 3 Feb 2022): the old Rs 2 lakh retail ceiling applied.
const maruti = { openDate: '2022-02-03' };

describe('individual application rule by board and issue date', () => {
  it('reads SME from the two-lot rule, SME before it, mainboard and no rows', () => {
    expect(individualCategory(rows, 'SME', conceptia.openDate)).toBe('sme_individual');
    expect(individualCategory(rows, 'SME', maruti.openDate)).toBe('retail');
    expect(individualCategory(rows, 'MAINBOARD', conceptia.openDate)).toBe('retail');
    expect(individualCategory([], 'SME', conceptia.openDate)).toBe('unknown');
    expect(retailMinLots(rows, 'SME', conceptia.openDate)).toBe(2);
  });

  it('caps an SME individual at exactly two lots, and gives no table when two lots are not above Rs 2 lakh', () => {
    const t = computeBidTiers(conceptia.lot, conceptia.cap, 2, 'sme_individual')!;
    expect([t.retail.min.lots, t.retail.max.lots, t.sNii.min.lots]).toEqual([2, 2, 3]);
    expect(computeBidTiers(1000, 90, 2, 'sme_individual')).toBeNull();
  });
});

describe('what an SME IPO page says', () => {
  it('lot table: one individual investor row, no "up to their capacity"', () => {
    render(
      <LotDetailsSection lotSize={conceptia.lot} priceRangeMin={77} priceRangeMax={conceptia.cap} faceValue={10}
        minRetailLots={2} category="sme_individual" />
    );
    expect(screen.getByText('Individual investor')).toBeInTheDocument();
    expect(screen.queryByText(/Retail/)).toBeNull();
    expect(screen.queryByText(/investment capacity/)).toBeNull();
    expect(screen.getByText(/applies for exactly 2 lots/)).toBeInTheDocument();
  });

  const reservation = {
    qibSharesOffered: 100000, niiSharesOffered: 100000, retailSharesOffered: 200000,
    retailMaxAllottees: null, employeeSharesOffered: null, anchorSharesOffered: null,
  };

  it('reservation table: no "up to Rs 2 lakhs" for a two-lot SME issue', () => {
    const { container } = render(
      <CategoryReservationSection reservationData={reservation} allocationPct={{ retail: 35 }} category="sme_individual" />
    );
    expect(container.textContent).not.toMatch(/up to ₹2 lakh|above ₹2 lakhs|Retail/);
    expect(within(container).getAllByText('Individual Investors').length).toBeGreaterThan(0);
    expect(container.textContent).toContain('Applications for exactly 2 lots, above ₹2 lakh');
    expect(container.textContent).toContain('Applications for more than 2 lots');
  });

  it('reservation table: states no amount when the rule is unknown, keeps Rs 2 lakh for the old regime and mainboard', () => {
    const unknown = render(<CategoryReservationSection reservationData={reservation} category="unknown" />);
    expect(unknown.container.textContent).not.toMatch(/₹2 lakh/);
    unknown.unmount();
    const old = render(<CategoryReservationSection reservationData={reservation} />);
    expect(old.container.textContent).toContain('up to ₹2 lakhs');
  });

  it('FAQ and summary say exactly two lots, not a "retail minimum"', () => {
    const faq = buildIpoFaq({
      companyName: 'Conceptia Technologies', status: 'UPCOMING', openDate: conceptia.openDate, closeDate: '2026-12-30',
      allotmentDate: null, listingDate: null, priceRangeMin: 77, priceRangeMax: conceptia.cap, lotSize: conceptia.lot,
      retailMinLots: 2, category: 'sme_individual', registrarName: null, upiCutoffTime: null,
    });
    const text = faq.map((f) => f.answer).join(' ');
    expect(text).toContain('An individual investor applies for exactly 2 lots (3,200 shares).');
    expect(text).not.toMatch(/minimum retail/);
    const short = buildInShort({
      companyName: 'Conceptia Technologies', segment: 'SME', status: 'UPCOMING', issueSize: null, issueType: null,
      freshIssue: null, ofsIssue: null, priceRangeMin: 77, priceRangeMax: 81, lotSize: 1600, openDate: conceptia.openDate,
      closeDate: '2026-12-30', allotmentDate: null, listingDate: null, registrar: null, minRetailLots: 2,
      category: 'sme_individual', todayIst: '2026-12-24',
    } as InShortInput);
    expect(short).toContain('so an individual investor applies for exactly 2 lots (₹2,59,200).');
  });
});

describe('SME list "Min invest" column', () => {
  const row = { id: 'c', segment: 'SME', lotSize: 1600, priceRangeMax: 81 };
  const cell = (lots: Record<string, number | null>) =>
    render(<>{minInvestColumn(lots).render!(undefined as never, row as never)}</>).container.textContent;

  it('counts the two-lot minimum, not one lot (it showed ₹1.3L for Conceptia)', () => {
    expect(cell({ c: 2 })).toContain('2.6L');
  });
  it('stays blank when the lot count is not verified', () => {
    expect(cell({})).toBe('—');
  });
});
