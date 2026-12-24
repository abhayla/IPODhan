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
    expect(shown.getByText(/1,62,78,688 shares/).textContent).toContain('Calculated by us');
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

  it('names Chittorgarh for its rows and the offer document otherwise', () => {
    const cg = render(<SellingShareholders sellers={sellers} fromChittorgarh />);
    expect(cg.getByText('Names and figures from Chittorgarh.')).toBeTruthy();
    cg.unmount();
    expect(render(<SellingShareholders sellers={sellers} />).getByText('From the offer document.')).toBeTruthy();
  });
});
