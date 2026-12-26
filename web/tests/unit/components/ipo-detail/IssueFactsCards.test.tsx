import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import '@testing-library/jest-dom';
import { IssueFactsCards } from '@/components/ipo-detail/IssueFactsCards';
import { IpoDetailsTiles } from '@/components/ipo-detail/IpoDetailsTiles';
import { blankLabels } from '@/lib/ipo-detail/blank-label';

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
  it('shows employee discount on a mainboard issue only, offer for sale on both segments', () => {
    const main = render(<IssueFactsCards {...base} freshIssueSize={400000000} offerForSaleSize={300000000} employeeDiscount={9} />);
    expect(main.container.textContent).toContain('Employee discount');
    expect(main.container.textContent).toContain('Offer for sale');
    const sme = render(<IssueFactsCards {...base} segment="SME" freshIssueSize={400000000} offerForSaleSize={300000000} employeeDiscount={9} />);
    expect(sme.container.textContent).not.toContain('Employee discount');
    expect(sme.container.textContent).toContain('Offer for sale₹30.00 Cr');
  });
  it('does not claim a sale type when the sizes do not prove it', () => {
    const { container } = render(<IssueFactsCards {...base} freshIssueSize={400000000} />);
    expect(container.textContent).not.toContain('Sale type');
  });
});

describe('IssueFactsCards: one issue size on the page', () => {
  // Meta Tech Ventures, prod 22 Dec 2026: size 16.18 cr, fresh 12.14 cr and OFS 3.23 cr exclude the market maker portion.
  const meta = { ...base, segment: 'SME', issueSize: 161800000, freshIssueSize: 121400000, offerForSaleSize: 32300000 };
  it('shows only the issue size when fresh plus OFS does not add up to it', () => {
    const text = render(<IssueFactsCards {...meta} />).container.textContent;
    expect(text).toContain('Issue size₹16.18 Cr');
    expect(text).not.toContain('Fresh issue');
    expect(text).not.toContain('12.14');
  });
  it('hides both parts on a mainboard issue too', () => {
    const text = render(<IssueFactsCards {...meta} segment="MAINBOARD" />).container.textContent;
    expect(text).not.toContain('3.23');
    expect(text).not.toContain('12.14');
  });
  it('shows the split when it is within 0.5% of the issue size', () => {
    const text = render(<IssueFactsCards {...meta} segment="MAINBOARD" freshIssueSize={129500000} />).container.textContent;
    expect(text).toContain('Fresh issue₹12.95 Cr');
    expect(text).toContain('Offer for sale₹3.23 Cr');
  });
});

describe('IssueFactsCards: SME split that excludes the market maker portion', () => {
  // Conceptia Technologies, 23 Dec 2026: issue 21.07 cr, fresh 20.01 cr, 1,31,200 shares reserved for the market maker, cap Rs 81.
  const conceptia = { ...base, segment: 'SME', issueSize: 210700000, freshIssueSize: 200100000, offerForSaleSize: 0, marketMakerShares: 131200, capPrice: 81 };
  const note = 'Excludes the market maker portion';

  it('shows the fresh issue and says it excludes the market maker portion', () => {
    const text = render(<IssueFactsCards {...conceptia} />).container.textContent;
    expect(text).toContain(`Fresh issue₹20.01 Cr${note}`);
    expect(text).toContain('Issue size₹21.07 Cr');
    // A market maker portion does not take away the sale type, and a stored zero offer for sale is a real "none".
    expect(text).toContain('Sale typeFresh capital only');
    expect(text).toContain('Offer for saleNone');
  });
  it('keeps the split hidden on an SME issue with an offer for sale that only adds up with the market maker portion', () => {
    // Fixture arithmetic: 12.14 + 3.23 + 1,05,600 x 77 (0.813 cr) = 16.18 cr.
    const text = render(<IssueFactsCards {...conceptia} issueSize={161800000} freshIssueSize={121400000} offerForSaleSize={32300000} marketMakerShares={105600} capPrice={77} />).container.textContent;
    expect(text).not.toContain('Fresh issue');
    expect(text).not.toContain('Offer for sale');
  });
  it('keeps the split hidden when the market maker shares or the cap price are not known', () => {
    for (const unknown of [{ marketMakerShares: null }, { capPrice: null }, { marketMakerShares: 0 }]) {
      const text = render(<IssueFactsCards {...conceptia} {...unknown} />).container.textContent;
      expect(text).not.toContain('Fresh issue');
    }
  });
  it('leaves a mainboard split as it was, with no note', () => {
    const text = render(<IssueFactsCards {...base} freshIssueSize={400000000} offerForSaleSize={300000000} marketMakerShares={131200} capPrice={81} />).container.textContent;
    expect(text).toContain('Fresh issue₹40.00 Cr');
    expect(text).toContain('Offer for sale₹30.00 Cr');
    expect(text).not.toContain(note);
  });
  it('never applies the market maker allowance to a mainboard issue', () => {
    const text = render(<IssueFactsCards {...conceptia} segment="MAINBOARD" />).container.textContent;
    expect(text).not.toContain('Fresh issue');
  });
  it('keeps a real mismatch hidden even with the market maker portion known', () => {
    // Anjali Labtech figures before OD-261: 925 + 300 cr against a 1,100 cr issue.
    const text = render(<IssueFactsCards {...conceptia} issueSize={11000000000} freshIssueSize={9250000000} offerForSaleSize={3000000000} />).container.textContent;
    expect(text).not.toContain('Fresh issue');
    expect(text).not.toContain('Offer for sale');
  });
});

describe('IssueFactsCards: offer for sale on an SME issue (D75)', () => {
  const sme = { ...base, segment: 'SME', issueSize: 700000000, freshIssueSize: 400000000, offerForSaleSize: 300000000 };

  it('shows both parts when fresh plus offer for sale adds up to the issue size', () => {
    const text = render(<IssueFactsCards {...sme} />).container.textContent;
    expect(text).toContain('Fresh issue₹40.00 Cr');
    expect(text).toContain('Offer for sale₹30.00 Cr');
  });
  it('shows only the issue size when the split does not add up', () => {
    const text = render(<IssueFactsCards {...sme} offerForSaleSize={200000000} />).container.textContent;
    expect(text).toContain('Issue size₹70.00 Cr');
    expect(text).not.toContain('Fresh issue');
    expect(text).not.toContain('Offer for sale');
  });
  it('says the offer for sale is none when it is a stored zero and the fresh issue is the whole issue', () => {
    for (const segment of ['SME', 'MAINBOARD']) {
      const text = render(<IssueFactsCards {...sme} segment={segment} freshIssueSize={700000000} offerForSaleSize={0} />).container.textContent;
      expect(text).toContain('Fresh issue₹70.00 Cr');
      expect(text).toContain('Offer for saleNone');
    }
  });
  it('says nothing about an offer for sale that was never read, or one the sizes do not bear out', () => {
    for (const props of [{ offerForSaleSize: null, freshIssueSize: 700000000 }, { offerForSaleSize: 0, freshIssueSize: 400000000 }]) {
      const text = render(<IssueFactsCards {...sme} {...props} />).container.textContent;
      expect(text).not.toContain('Offer for saleNone');
    }
  });
  it('leaves a mainboard page unchanged', () => {
    const text = render(<IssueFactsCards {...sme} segment="MAINBOARD" />).container.textContent;
    expect(text).toContain('Fresh issue₹40.00 Cr');
    expect(text).toContain('Offer for sale₹30.00 Cr');
  });
});

describe('IpoDetailsTiles', () => {
  const t = {
    blank: blankLabels({ 'ipos.priceRangeMax': 'NOT_ANNOUNCED_YET' }), priceMin: 114, priceMax: 120, issueType: 'BOOK_BUILDING', lotSize: 1200, minRetailLots: 2, issueSize: 700000000, marketCap: null };
  it('labels a band "Price band" and a fixed price "Issue price"', () => {
    expect(render(<IpoDetailsTiles {...t} />).container.textContent).toContain('Price band₹114 to ₹120');
    const fixed = render(<IpoDetailsTiles {...t} issueType="FIXED_PRICE" priceMin={120} />);
    expect(fixed.container.textContent).toContain('Issue price₹120');
    expect(fixed.container.textContent).not.toContain('Price band');
  });
  it('works out the minimum investment from the lots rule', () => {
    expect(render(<IpoDetailsTiles {...t} />).container.textContent).toContain('₹2,88,0002 lots at ₹120');
  });
  it('shows "Not announced yet", never N/A, for an undeclared price', () => {
    const { container } = render(<IpoDetailsTiles {...t} priceMin={null} priceMax={null} lotSize={null} />);
    expect(container.textContent).toContain('Not announced yet');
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

describe('share counts (document reading PR 3a)', () => {
  const base = {
    segment: 'SME', issueSize: 405000000, issueType: null, faceValue: 10, freshIssueSize: null,
    offerForSaleSize: null, employeeDiscount: null, exchanges: null, isin: null,
  };

  it('shows the counts the offer document prints', () => {
    const { container } = render(
      <IssueFactsCards {...base} shareCounts={{ issue: 4049600, preIssue: 11241098, postIssue: 15290698 }} />
    );
    expect(container.textContent).toContain('Issue size in shares40,49,600 shares');
    expect(container.textContent).toContain('Shares before the issue1,12,41,098');
    expect(container.textContent).toContain('Shares after the issue1,52,90,698');
  });

  it('leaves out a count that is not known, and shows none while the switch is off', () => {
    const { container } = render(<IssueFactsCards {...base} shareCounts={{ issue: null, preIssue: 4214000, postIssue: null }} />);
    expect(container.textContent).toContain('Shares before the issue42,14,000');
    expect(container.textContent).not.toContain('Shares after the issue');
    expect(container.textContent).not.toContain('Issue size in shares');
    const off = render(<IssueFactsCards {...base} />);
    expect(off.container.textContent).not.toContain('Shares before the issue');
  });
});
