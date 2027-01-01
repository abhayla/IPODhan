/** The calculated rows and the source line of the sellers block. */
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { IssueFactsCards } from '@/components/ipo-detail/IssueFactsCards';
import { SellingShareholders } from '@/components/ipo-detail/SellingShareholders';
import { IPOTimelineWidget } from '@/components/ipo/IPOTimelineWidget';

const facts = {
  segment: 'MAINBOARD', issueSize: 5000000000, issueType: null, faceValue: 2, freshIssueSize: null,
  offerForSaleSize: null, employeeDiscount: null, exchanges: null, isin: null,
};
const sellers = [{ name: 'Manak Chand Talera', holderType: 'PROMOTER', sharesOffered: 4933766, amountInr: '523000000.00' }];

describe('calculated fields and sellers source', () => {
  it('shows the net offer with its source, and no row without a figure', () => {
    const shown = render(<IssueFactsCards {...facts} netOfferShares={16278688} />);
    expect(shown.getByText('Net offer to public')).toBeTruthy();
    expect(shown.getByText(/1,62,78,688 shares/).textContent).toContain('Calculated by IPODhan');
    shown.unmount();
    expect(render(<IssueFactsCards {...facts} netOfferShares={null} />).queryByText('Net offer to public')).toBeNull();
  });

  it('shows the worked-out UPI cut-off only when none is stored', () => {
    const ipo = { openDate: '2026-12-28', closeDate: '2026-12-30', allotmentDate: null, listingDate: null, status: 'UPCOMING' };
    const rule = '5:00 PM on the last day (SEBI rule)';
    const worked = render(<IPOTimelineWidget ipo={ipo} computedUpiCutoffTime={rule} />);
    expect(worked.getByText(rule)).toBeTruthy();
    worked.unmount();
    expect(render(<IPOTimelineWidget ipo={ipo} upiCutoffTime="17:00" computedUpiCutoffTime={rule} />).queryByText(rule)).toBeNull();
  });

  it('says public sources for filled rows, and claims no origin where no mark is stored', () => {
    const cg = render(<SellingShareholders sellers={sellers} fromChittorgarh />);
    expect(cg.getByText('From public sources')).toBeTruthy();
    expect(cg.queryByText(/Chittorgarh/)).toBeNull();
    cg.unmount();
    expect(render(<SellingShareholders sellers={sellers} />).queryByText(/offer document|public sources/)).toBeNull();
  });

  it('says a Chittorgarh share count of a rupee-amount offer is at the upper price, and never calls it the most', () => {
    const cg = render(<SellingShareholders sellers={sellers} fromChittorgarh />);
    expect(cg.getByRole('columnheader', { name: 'Offered' })).toBeTruthy();
    expect(cg.getByText(/share count is worked out at the upper price/)).toBeTruthy();
    cg.unmount();
    const doc = render(<SellingShareholders sellers={sellers} />);
    expect(doc.getByRole('columnheader', { name: 'Offered (up to)' })).toBeTruthy();
    expect(doc.queryByText(/upper price/)).toBeNull();
  });

  it('marks the two share counts that move with the price as at the upper price', () => {
    const { container } = render(
      <IssueFactsCards {...facts} shareCounts={{ issue: 4049600, preIssue: 11241098, postIssue: 15290698 }} />
    );
    expect(container.textContent).toContain('40,49,600 sharesAt the upper price');
    expect(container.textContent).toContain('1,52,90,698At the upper price');
    expect(container.textContent).not.toContain('1,12,41,098At the upper price');
  });

  it('leaves the upper-price note off a fixed-price issue, which has one price', () => {
    const { container } = render(
      <IssueFactsCards {...facts} issueType="FIXED_PRICE" shareCounts={{ issue: 5651200, preIssue: 14300000, postIssue: 18831200 }} />
    );
    expect(container.textContent).toContain('1,88,31,200');
    expect(container.textContent).not.toContain('At the upper price');
  });
});


describe('worked-out share counts (D105)', () => {
  it('marks them as expected at the upper price', () => {
    const { getByText, getAllByText } = render(
      <IssueFactsCards
        segment="MAINBOARD" issueSize={4_750_000_000} issueType={null} faceValue={10} freshIssueSize={4_750_000_000}
        offerForSaleSize={null} employeeDiscount={null} exchanges={['NSE']} isin={null}
        expected={{ fresh: 14_843_750, afterIssue: 64_843_750, price: 320 }}
      />
    );
    expect(getByText('about 1.48 crore')).toBeTruthy();
    expect(getByText('about 6.48 crore')).toBeTruthy();
    expect(getAllByText('Calculated by IPODhan: expected at the upper price of ₹320')).toHaveLength(2);
  });
});
