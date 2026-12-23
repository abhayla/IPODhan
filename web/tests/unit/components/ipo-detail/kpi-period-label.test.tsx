// E-kpi-part-year-return: a return or earnings tile always names its full fiscal year.
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { hideUnprovenPeriodFigures } from '@ipodhan/shared/utils/kpi-period';
import { KPIHighlightSection } from '@/components/ipo-detail/KPIHighlightSection';

const ipoData = { priceRangeMax: 519, issueSize: null };
const tiles = (row: Record<string, unknown>) => {
  const shown = hideUnprovenPeriodFigures(row)!;
  return render(<KPIHighlightSection financialData={shown as never} ipoData={ipoData} />);
};

describe('KPI tiles and the fiscal year', () => {
  it('shows no return tile for a stored part-year figure with no proven year', () => {
    tiles({ marketCap: 1290.72, roe: 19.55, ronw: 19.55, postIpoEps: 16.8 });
    expect(screen.queryByText(/Return on/)).toBeNull();
    expect(screen.queryByText(/Post-IPO EPS|Price-to-Earnings/)).toBeNull();
  });

  it('names the year beside each proven figure and keeps the post-issue side blank', () => {
    tiles({
      roe: 35.45, preIpoEps: 15.36, postIpoEps: 16.8,
      kpiPeriods: { roe: { fy: 2025, v: 35.45 }, preIpoEps: { fy: 2025, v: 15.36 } },
    });
    expect(screen.getByText('Return on Equity (ROE), FY2025')).toBeTruthy();
    expect(screen.getByText('Pre-IPO EPS, FY2025')).toBeTruthy();
    expect(screen.getByText('Post-IPO EPS')).toBeTruthy();
  });

  it('names the year of the computed P/E', () => {
    render(<KPIHighlightSection financialData={{ peRatio: 17.91, periodYears: { peRatio: 2026 } } as never} ipoData={ipoData} />);
    expect(screen.getByText('Price-to-Earnings (P/E), FY2026')).toBeTruthy();
  });
});
