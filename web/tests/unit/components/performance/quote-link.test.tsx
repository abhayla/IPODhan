import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useRouter } from 'next/navigation';
import { useAdminSession } from '@/hooks/useAdminSession';
import { MainboardPerformanceTrackerClient } from '@/components/performance/MainboardPerformanceTrackerClient';
import { SMEPerformanceTrackerClient } from '@/components/performance/SMEPerformanceTrackerClient';

vi.mock('next/navigation', () => ({ useRouter: vi.fn() }));
vi.mock('@/hooks/useAdminSession');

/** Real prod shapes (23 Dec 2026): the page slug is never an exchange symbol. */
const row = (symbol: string | null, listingExchanges: string[] | null) => ({
  id: '1',
  companyName: 'Acme Foods Ltd',
  slug: 'acme-foods-ltd',
  listedOn: '2026-12-01',
  issuePrice: 100,
  listingDayClose: 110,
  listingDayGain: 10,
  currentPrice: null,
  currentPriceAsOf: null,
  profitLoss: null,
  symbol,
  listingExchanges,
});

describe.each([
  ['Mainboard', MainboardPerformanceTrackerClient],
  ['SME', SMEPerformanceTrackerClient],
])('%s tracker quote link', (_name, Client) => {
  beforeEach(() => {
    (useRouter as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ push: vi.fn() });
    vi.mocked(useAdminSession).mockReturnValue({ isAdmin: false, loading: false });
  });

  const open = (symbol: string | null, exchanges: string[] | null) => {
    render(<Client initialYear="2026" initialData={[row(symbol, exchanges)]} />);
    fireEvent.click(screen.getByRole('button', { name: /links for Acme Foods Ltd/ }));
  };
  const quoteLink = () => screen.queryByRole('link', { name: /stock quotes/i });

  it('links an NSE-listed IPO by its stored symbol, not the page slug', () => {
    open('M&MFOODS', ['BSE', 'NSE']);
    expect(quoteLink()).toHaveAttribute('href', 'https://www.nseindia.com/get-quotes/equity?symbol=M%26MFOODS');
  });

  it.each([
    ['a BSE-only IPO', 'ACME', ['BSE']],
    ['an NSE IPO with no stored symbol', null, ['NSE']],
    ['an IPO with no stored exchange', 'ACME', null],
  ])('shows no quote link for %s, and keeps the detail link', (_case, symbol, exchanges) => {
    open(symbol, exchanges);
    expect(quoteLink()).toBeNull();
    expect(screen.getByRole('link', { name: /IPO details for Acme Foods Ltd/ })).toBeInTheDocument();
  });
});
