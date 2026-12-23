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
    for (const title of ['Market Capitalization', 'Return on Net Worth (RoNW)', 'Price-to-Book Value', 'EPS Comparison', 'P/E Ratio Comparison']) {
      expect(screen.queryByText(title)).toBeNull();
    }
    expect(screen.queryByText('N/A')).toBeNull();
  });

  it('keeps a comparison tile when one side has a value', () => {
    render(<KPIHighlightSection financialData={{ ...EMPTY, preIpoEps: 5 }} ipoData={ipoData} />);
    expect(screen.getByText('EPS Comparison')).toBeTruthy();
    expect(screen.getByText('P/E Ratio Comparison')).toBeTruthy();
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
