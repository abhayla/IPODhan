import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { IPOHeader } from '@/components/ipo/IPOHeader';
import type { IPO } from '@/lib/db/types';
import { DEFAULT_HISTORICAL_FIELDS } from '@/lib/db/types';

// IPOHeader renders <AddToCompareButton>, which calls useRouter() from
// next/navigation — unmounted in jsdom → "invariant expected app router to be
// mounted". Mock the App Router (canonical pattern, see tests/unit/app/ipos/slug/page.test.tsx).
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({
    push: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
  })),
  useSearchParams: vi.fn(() => new URLSearchParams()),
  usePathname: vi.fn(() => '/ipos/test-company'),
}));

const mockIPO: IPO = {
  ...DEFAULT_HISTORICAL_FIELDS,
  id: '1',
  companyName: 'Test Company Ltd',
  slug: 'test-company',
  segment: 'MAINBOARD' as const,
  offeringType: 'IPO' as const,
  sector: 'Technology',
  issueSize: '500.00',
  priceRangeMin: 100,
  priceRangeMax: 120,
  lotSize: 100,
  status: 'OPEN',
  openDate: '2025-01-10',
  closeDate: '2025-01-12',
  allotmentDate: '2025-01-15',
  listingDate: '2025-01-20',
  companyDescription: 'A technology company',
  faceValue: 10,
  listingExchanges: ['NSE', 'BSE'],
  registrar: 'Link Intime',
  registrarId: null,
  leadManagers: ['Manager 1', 'Manager 2'],
  rating: 4.5,
  ratingRationale: 'Strong fundamentals',
  ratingOverride: false,
  createdAt: new Date(),
  updatedAt: new Date(),
  lastScrapedAt: null,
};

describe('IPOHeader', () => {
  it('should render company name as h1', () => {
    render(<IPOHeader ipo={mockIPO} />);
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toHaveTextContent('Test Company Ltd');
  });

  it('should display correct status badge for OPEN status', () => {
    render(<IPOHeader ipo={{ ...mockIPO, closeDate: '2099-01-12' }} />);
    expect(screen.getByText(/^Open Now/)).toBeInTheDocument();
  });

  // E-status-closeday-tz (OD-220): a stored OPEN reads Closed once the bidding cut-off of the close day has passed.
  it('shows Closed after the 17:00 IST cut-off on the close day, Open Now before it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const ipo = { ...mockIPO, closeDate: '2026-12-15' };
      vi.setSystemTime(new Date('2026-12-15T11:29:00Z'));
      const before = render(<IPOHeader ipo={ipo} />);
      expect(await screen.findByText(/^Open Now/)).toBeInTheDocument();
      before.unmount();
      vi.setSystemTime(new Date('2026-12-15T11:31:00Z'));
      render(<IPOHeader ipo={ipo} />);
      expect((await screen.findAllByText(/^Closed/)).length).toBeGreaterThan(0);
      expect(screen.queryByText(/^Open Now/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('should display category badge', () => {
    render(<IPOHeader ipo={mockIPO} />);
    expect(screen.getByText('MAINBOARD')).toBeInTheDocument();
  });

  it('should display sector information', () => {
    render(<IPOHeader ipo={mockIPO} />);
    expect(screen.getByText('Technology')).toBeInTheDocument();
  });

  it("uses the IPO's own upi_cutoff_time: 4:30 PM IST closes the badge at 11:00Z, not 11:30Z", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const ipo = { ...mockIPO, closeDate: '2026-12-15', ipoDetails: { upiCutoffTime: '4:30 PM' } } as unknown as IPO;
      vi.setSystemTime(new Date('2026-12-15T11:10:00Z'));
      render(<IPOHeader ipo={ipo} />);
      expect((await screen.findAllByText(/^Closed/)).length).toBeGreaterThan(0);
      expect(screen.queryByText(/^Open Now/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the detail page hands only upiCutoffTime to the header, or the own cut-off never reaches the badge (OD-220)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('app/ipos/[slug]/page.tsx', 'utf8');
    expect(src).toMatch(/<IPOHeader\s+ipo=\{\{\s*\.\.\.ipo,\s*ipoDetails:\s*ipoDetails\s*\?\s*\{\s*upiCutoffTime:\s*ipoDetails\.upiCutoffTime\s*\}\s*:\s*null/);
  });
});

describe('IPOHeader exchange chip', () => {
  it('names the exchange when no symbol is stored yet', () => {
    render(<IPOHeader ipo={{ ...mockIPO, listingExchanges: ['BSE'], symbol: null }} />);
    expect(screen.getByText('BSE')).toBeInTheDocument();
  });

  it('shows exchanges and symbol together', () => {
    render(<IPOHeader ipo={{ ...mockIPO, listingExchanges: ['BSE', 'NSE'], symbol: 'ACME' }} />);
    expect(screen.getByText('BSE + NSE · ACME')).toBeInTheDocument();
  });
});

describe('IPOHeader status badge for a pulled IPO', () => {
  it.each([
    ['POSTPONED', 'Postponed'],
    ['WITHDRAWN', 'Withdrawn'],
    ['DELISTED', 'Delisted'],
  ] as const)('reads %s as the plain word %s', (status, label) => {
    render(<IPOHeader ipo={{ ...mockIPO, status }} />);
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.queryByText(status)).not.toBeInTheDocument();
  });
});
