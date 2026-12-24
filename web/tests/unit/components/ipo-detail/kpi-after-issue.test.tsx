// OD-297: the computed tiles name their year and basis, and a price band shows a range.
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { KPIHighlightSection } from '@/components/ipo-detail/KPIHighlightSection';

const ipoData = { priceRangeMax: 134, issueSize: null };
const computed = {
  marketCap: 600.43, peRatio: 17.91, peRatioFloor: 16.98, peBasis: 'restated consolidated', periodYears: { peRatio: 2026 },
  epsAfterIssue: 7.48, peAfterIssue: 17.92, earningsYear: 2026, earningsBasis: 'restated consolidated',
  priceToBook: 2.79, priceToBookFloor: 2.65, bookYear: 2026, bookBasis: 'restated consolidated',
};
const show = (data: Record<string, unknown>) =>
  render(<KPIHighlightSection financialData={data as never} ipoData={ipoData} />);

describe('computed valuation tiles', () => {
  it('shows EPS and P/E after the issue with year and basis', () => {
    show(computed);
    expect(screen.getByText('EPS after the issue, FY2026, restated consolidated')).toBeTruthy();
    expect(screen.getByText('P/E after the issue, FY2026, restated consolidated')).toBeTruthy();
    expect(screen.getByText('₹7.48')).toBeTruthy();
    expect(screen.getByText('17.92x')).toBeTruthy();
  });
  it('shows a price band as a range', () => {
    show(computed);
    expect(screen.getByText('16.98x to 17.91x')).toBeTruthy();
    expect(screen.getByText('Price-to-Earnings (P/E), FY2026, restated consolidated')).toBeTruthy();
    expect(screen.getByText('Price to book, FY2026, restated consolidated')).toBeTruthy();
    expect(screen.getByText('2.65x to 2.79x')).toBeTruthy();
  });
  it('leaves the printed pre/post EPS comparison alone when the document gave the post-issue figure', () => {
    show({ ...computed, preIpoEps: 9, postIpoEps: 7.5 });
    expect(screen.queryByText(/^EPS after the issue/)).toBeNull();
  });
  it('shows nothing for figures that are blank', () => {
    show({ marketCap: 600.43 });
    expect(screen.queryByText(/after the issue|Price to book/)).toBeNull();
  });
});
