/**
 * Unit Tests for ComparisonTable Component
 *
 * Tests:
 * - Table rendering with comparison data
 * - Value highlighting logic (best values in each row)
 * - Loading state skeleton
 * - Error state display
 * - Empty state when no data
 * - Number formatting (currency, percentage)
 * - Responsive behavior
 */

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ComparisonTable } from '@/components/tools/ComparisonTable';
import type { IPOComparison } from '@/lib/types/comparison';

// ==================== TEST DATA ====================

const mockComparisonData: IPOComparison[] = [
  {
    slug: 'alpha-tech-ipo',
    companyName: 'Alpha Tech IPO',
    priceRange: { min: 300, max: 350 },
    lotSize: 40,
    status: 'OPEN',
    subscription: {
      qib: 2.5,
      nii: 3.2,
      retail: 1.8,
      total: 2.4,
    },
    financials: {
      peRatio: 25.5,
      roe: 18.5,
      revenueGrowth: 35.2,
      eps: 12.5,
    },
    rating: 4,
  },
  {
    slug: 'beta-finance-ipo',
    companyName: 'Beta Finance IPO',
    priceRange: { min: 500, max: 600 },
    lotSize: 25,
    status: 'UPCOMING',
    subscription: {
      qib: null,
      nii: null,
      retail: null,
      total: null,
    },
    financials: {
      peRatio: 18.2,
      roe: 22.3,
      revenueGrowth: 28.7,
      eps: 18.9,
    },
    rating: 5,
  },
  {
    slug: 'gamma-industries-ipo',
    companyName: 'Gamma Industries IPO',
    priceRange: { min: 150, max: 180 },
    lotSize: 75,
    status: 'CLOSED',
    subscription: {
      qib: 3.1,
      nii: 2.8,
      retail: 2.2,
      total: 2.9,
    },
    financials: {
      peRatio: 30.1,
      roe: 15.8,
      revenueGrowth: 20.5,
      eps: 8.2,
    },
    rating: 3,
  },
];

// ==================== TESTS ====================

describe('ComparisonTable Component', () => {
  it('should render loading skeleton when isLoading is true', () => {
    render(<ComparisonTable comparisonData={[]} isLoading={true} />);

    // Check for skeleton elements using data-slot attribute
    const skeletons = screen.getAllByRole('generic', { hidden: true }).filter(
      (el) => el.getAttribute('data-slot') === 'skeleton'
    );
    expect(skeletons.length).toBeGreaterThan(0);
  });

  it('should render error state when error prop is provided', () => {
    const errorMessage = 'Failed to load comparison data';

    render(
      <ComparisonTable comparisonData={[]} error={errorMessage} />
    );

    expect(screen.getByText(errorMessage)).toBeInTheDocument();
  });

  it('should render empty state when no comparison data', () => {
    render(<ComparisonTable comparisonData={[]} />);

    expect(
      screen.getByText(/No comparison data available/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Please select at least 2 IPOs/i)
    ).toBeInTheDocument();
  });

  it('should render table with comparison data', () => {
    render(<ComparisonTable comparisonData={mockComparisonData} />);

    // Check for table header
    expect(screen.getByText('IPO Comparison')).toBeInTheDocument();
    expect(
      screen.getByText(/Side-by-side comparison/i)
    ).toBeInTheDocument();

    // Check for company names — each renders twice (mobile stacked card +
    // desktop table, both present in jsdom since CSS media queries don't apply)
    expect(screen.getAllByText('Alpha Tech IPO').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Beta Finance IPO').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Gamma Industries IPO').length).toBeGreaterThan(0);
  });

  it('should display status badges for each IPO', () => {
    render(<ComparisonTable comparisonData={mockComparisonData} />);

    // Badges render in both the mobile card header and the desktop table header
    expect(screen.getAllByText('OPEN').length).toBeGreaterThan(0);
    expect(screen.getAllByText('UPCOMING').length).toBeGreaterThan(0);
    expect(screen.getAllByText('CLOSED').length).toBeGreaterThan(0);
  });

  it('should format currency values correctly', () => {
    render(<ComparisonTable comparisonData={mockComparisonData} />);

    // Check for formatted price ranges
    expect(screen.getByText(/₹300 - ₹350/)).toBeInTheDocument();
    expect(screen.getByText(/₹500 - ₹600/)).toBeInTheDocument();
    expect(screen.getByText(/₹150 - ₹180/)).toBeInTheDocument();
  });

  it('should format subscription values correctly', () => {
    render(<ComparisonTable comparisonData={mockComparisonData} />);

    // Check for subscription values with 'x' suffix
    expect(screen.getByText('2.50x')).toBeInTheDocument();
    expect(screen.getByText('3.20x')).toBeInTheDocument();
    expect(screen.getByText('1.80x')).toBeInTheDocument();
  });

  it('should display "N/A" for null values', () => {
    render(<ComparisonTable comparisonData={mockComparisonData} />);

    // Beta Finance has null subscription values
    const naElements = screen.getAllByText('N/A');
    expect(naElements.length).toBeGreaterThan(0);
  });

  it('should display lot size with "shares" suffix', () => {
    render(<ComparisonTable comparisonData={mockComparisonData} />);

    // Renders in both the mobile card and the desktop table
    expect(screen.getAllByText('40 shares').length).toBeGreaterThan(0);
    expect(screen.getAllByText('25 shares').length).toBeGreaterThan(0);
    expect(screen.getAllByText('75 shares').length).toBeGreaterThan(0);
  });

  it('should highlight best rating value', () => {
    const { container } = render(
      <ComparisonTable comparisonData={mockComparisonData} />
    );

    // Beta Finance has rating of 5 (highest)
    // Find the cell containing "5/5"
    const ratingCells = container.querySelectorAll('td');
    const bestRatingCell = Array.from(ratingCells).find(
      (cell) => cell.textContent?.includes('5/5')
    );

    expect(bestRatingCell).toBeDefined();
    // Check for highlight class (green background)
    expect(bestRatingCell?.className).toContain('bg-green');
  });

  it('should highlight best ROE value', () => {
    const { container } = render(
      <ComparisonTable comparisonData={mockComparisonData} />
    );

    // Beta Finance has highest ROE (22.3%)
    const cells = container.querySelectorAll('td');
    const roeCell = Array.from(cells).find(
      (cell) => cell.textContent?.includes('22.30%') && cell.className.includes('bg-green')
    );

    expect(roeCell).toBeDefined();
  });

  it('should highlight lowest P/E ratio (better value)', () => {
    const { container } = render(
      <ComparisonTable comparisonData={mockComparisonData} />
    );

    // Beta Finance has lowest P/E (18.2)
    const cells = container.querySelectorAll('td');
    const peCell = Array.from(cells).find(
      (cell) => cell.textContent?.includes('18.20') && cell.className.includes('bg-green')
    );

    expect(peCell).toBeDefined();
  });

  it('should render all metric rows', () => {
    render(<ComparisonTable comparisonData={mockComparisonData} />);

    // Check for all metric labels. Some short labels (Price Range, Lot Size,
    // P/E Ratio) are reused verbatim by the mobile stacked-card
    // view alongside the desktop table, so they match twice in jsdom — the
    // rest are desktop-table-only full names and still match once.
    expect(screen.getAllByText('Price Range').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Lot Size').length).toBeGreaterThan(0);
    expect(screen.getByText('QIB Subscription')).toBeInTheDocument();
    expect(screen.getByText('NII Subscription')).toBeInTheDocument();
    expect(screen.getByText('Retail Subscription')).toBeInTheDocument();
    expect(screen.getByText('Total Subscription')).toBeInTheDocument();
    expect(screen.queryByText(/GMP|grey market/i)).not.toBeInTheDocument();
    expect(screen.getAllByText('P/E Ratio').length).toBeGreaterThan(0);
    expect(screen.getByText('Return on Equity (ROE)')).toBeInTheDocument();
    expect(screen.getByText('Revenue Growth (CAGR)')).toBeInTheDocument();
    expect(screen.getByText('Earnings Per Share (EPS)')).toBeInTheDocument();
    expect(screen.getByText('IPODhan Rating')).toBeInTheDocument();
  });

  it('should render legend explaining highlights', () => {
    render(<ComparisonTable comparisonData={mockComparisonData} />);

    expect(screen.getByText('Best value')).toBeInTheDocument();
    expect(screen.getByText(/N\/A = Data not available/i)).toBeInTheDocument();
  });

  it('should handle 2 IPO comparison', () => {
    const twoIPOs = mockComparisonData.slice(0, 2);

    render(<ComparisonTable comparisonData={twoIPOs} />);

    // Renders in both the mobile card and the desktop table
    expect(screen.getAllByText('Alpha Tech IPO').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Beta Finance IPO').length).toBeGreaterThan(0);
    expect(screen.queryByText('Gamma Industries IPO')).not.toBeInTheDocument();
  });

  it('should render table element for accessibility', () => {
    render(<ComparisonTable comparisonData={mockComparisonData} />);

    const table = screen.getByRole('table');
    expect(table).toBeInTheDocument();
  });
});

describe('reading time beside subscription (requirement 10.10)', () => {
  const live = { ...mockComparisonData[0], subscription: { ...mockComparisonData[0].subscription, total: 2.5, asAt: '2027-01-07T11:30:00.000Z' } };

  it('states the time in the phone card and the desktop total row', () => {
    render(<ComparisonTable comparisonData={[live]} />);
    expect(screen.getAllByText('As at 5:00 PM, 7 Jan')).toHaveLength(2);
  });

  it('claims no time for a final figure', () => {
    render(<ComparisonTable comparisonData={[{ ...live, subscription: { ...live.subscription, asAt: null } }]} />);
    expect(screen.queryByText(/As at/)).not.toBeInTheDocument();
  });
});

describe('ComparisonTable predecessor note', () => {
  const NOTE = "FY2026 profit and loss figures combine an earlier proprietorship with the company.";

  it('is beside the ratios for the IPO that has it, on the phone cards and the desktop table', () => {
    render(<ComparisonTable comparisonData={[{ ...mockComparisonData[0], entityNote: NOTE }, mockComparisonData[1]]} />);
    expect(screen.getAllByTestId('predecessor-note')).toHaveLength(2);
  });

  it('is absent when no compared IPO has one', () => {
    render(<ComparisonTable comparisonData={mockComparisonData} />);
    expect(screen.queryByTestId('predecessor-note')).toBeNull();
    expect(screen.queryByText('About these figures')).toBeNull();
  });
});
