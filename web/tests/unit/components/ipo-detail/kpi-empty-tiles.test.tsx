import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { KPIHighlightSection } from '@/components/ipo-detail/KPIHighlightSection';

// PR 1b of the document reading plan: a KPI with no value has no tile, rather than a tile reading "N/A".
const ipoData = { priceRangeMax: 75, issueSize: 300_000_000 };
const EMPTY = { marketCap: null, preIpoEps: null, postIpoEps: null, ronw: null, roe: null, netWorth: null };

describe('KPI tiles with no value', () => {
  it('shows only the tiles that have a value', () => {
    render(<KPIHighlightSection financialData={{ ...EMPTY, roe: 18.4 }} ipoData={ipoData} />);
    expect(screen.getByText('Return on Equity (ROE)')).toBeTruthy();
    for (const title of ['Market Capitalization', 'Return on Net Worth (RoNW)', 'Price-to-Book Value', 'EPS Comparison', 'Price-to-Earnings (P/E)']) {
      expect(screen.queryByText(title)).toBeNull();
    }
    expect(screen.queryByText('N/A')).toBeNull();
  });

  it('keeps a comparison tile when one side has a value', () => {
    render(<KPIHighlightSection financialData={{ ...EMPTY, preIpoEps: 5 }} ipoData={ipoData} />);
    expect(screen.getByText('EPS Comparison')).toBeTruthy();
    // OD-284: P/E is the one computed at read time, never worked from the stored pre/post IPO EPS.
    expect(screen.queryByText('Price-to-Earnings (P/E)')).toBeNull();
  });

  it('shows the computed P/E when there is one', () => {
    render(<KPIHighlightSection financialData={{ ...EMPTY, peRatio: 17.91 }} ipoData={ipoData} />);
    expect(screen.getByText('Price-to-Earnings (P/E)')).toBeTruthy();
    expect(screen.getByText('17.91x')).toBeTruthy();
  });

  it('shows no price-to-book: the issue size is not the share count of the company', () => {
    render(<KPIHighlightSection financialData={{ ...EMPTY, netWorth: 1650, roe: 1 }} ipoData={ipoData} />);
    expect(screen.queryByText('Price-to-Book Value')).toBeNull();
  });

  it('shows a real zero, which is a value', () => {
    render(<KPIHighlightSection financialData={{ ...EMPTY, roe: 0 }} ipoData={ipoData} />);
    expect(screen.getByText('Return on Equity (ROE)')).toBeTruthy();
    expect(screen.queryByText('N/A')).toBeNull();
  });
});

describe('returns the offer document states (E-roe-tile-blank)', () => {
  it('shows them with year and basis on an IPO with no stored financial row', () => {
    render(
      <KPIHighlightSection financialData={null} ipoData={{}} stated={{ roe: 37.58, ronw: null, fiscalYear: 2026, basis: 'restated' }} />
    );
    expect(screen.getByText('Return on Equity (ROE), FY2026, restated')).toBeTruthy();
    expect(screen.getByText('37.6%')).toBeTruthy();
    expect(screen.queryByText(/Return on Net Worth/)).toBeNull();
  });
});

// E-pe-tooltip-ofs: an offer for sale issues no new shares, so no wording may say every IPO dilutes.
describe('KPI wording holds for an offer for sale', () => {
  it('does not claim that new shares are always issued', () => {
    const { container } = render(
      <KPIHighlightSection financialData={{ ...EMPTY, preIpoEps: 5, postIpoEps: 5, peRatio: 17.91 }} ipoData={ipoData} />
    );
    const text = `${container.textContent} ${Array.from(container.querySelectorAll('[title],[aria-label]'))
      .map((n) => `${n.getAttribute('title')} ${n.getAttribute('aria-label')}`)
      .join(' ')}`;
    expect(text).not.toContain('account for dilution from new shares issued');
    expect(text).toContain('An offer for sale on its own issues no new shares.');
  });
});
