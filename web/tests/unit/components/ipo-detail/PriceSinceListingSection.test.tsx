import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PriceSinceListingSection, ShareActionNotice } from '@/components/ipo-detail/PriceSinceListingSection';

const price = {
  date: '2026-12-18', noTradeSince: false, exchange: 'BSE' as const, close: 78.5, issuePrice: 99, previousClose: 80.1,
  dayChange: -1.6, dayChangePercent: -2, dayLow: 74, dayHigh: 86, volume: 38400,
  sinceListing: { low: 74, high: 102 }, changeSinceIssuePercent: -20.71,
  chart: [{ date: '2026-12-04', close: 102 }, { date: '2026-12-18', close: 78.5 }],
};

describe('PriceSinceListingSection', () => {
  it('always states the date of the price and carries no advice wording', () => {
    const { container } = render(<PriceSinceListingSection price={price} />);
    expect(screen.getByText(/End-of-day BSE price, 18 Dec 2026/)).toBeInTheDocument();
    expect(screen.getByText('−₹1.60 (−2.00%) that day')).toBeInTheDocument();
    expect(screen.getByRole('img')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/\b(buy|sell|hold|GMP|grey)\b/i);
  });

  it('leaves out every figure it was not given, and never draws an empty chart', () => {
    render(<PriceSinceListingSection price={{ ...price, sinceListing: null, changeSinceIssuePercent: null, issuePrice: null, chart: null, noTradeSince: true }} />);
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText('Since listing')).toBeNull();
    expect(screen.queryByText('Issue price')).toBeNull();
    expect(screen.getByText(/No trade recorded since then/)).toBeInTheDocument();
  });
});

describe('ShareActionNotice', () => {
  it('says why no current price or gain is shown after a split', () => {
    render(<ShareActionNotice action={{ exDate: '2026-08-25', note: 'Share split (face value ₹10 to ₹1)' }} />);
    expect(screen.getByTestId('share-action-notice').textContent).toBe(
      'Share split (face value ₹10 to ₹1), ex-date 25 Aug 2026. Current price and gain since issue are not shown after it, because they are not comparable with the issue price.'
    );
  });
});
