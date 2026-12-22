import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ListingIndexClient } from '@/components/listing/ListingIndexClient';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/sme-ipos',
  useSearchParams: () => new URLSearchParams(),
}));

const row = {
  id: 't', companyName: 'Twinkle Papers', slug: 'twinkle-papers-ltd', segment: 'SME', offeringType: 'IPO',
  status: 'LISTED', openDate: '2026-06-26', closeDate: '2026-07-03', listingDate: null, listingNotConfirmed: true,
};

describe('list page, listing not confirmed (OD-234)', () => {
  it('says "Not confirmed" in the listing column, never a date or TBA', () => {
    render(<ListingIndexClient segmentLabel="SME" data={[row as never]} allTimeTotal={1} gainsMap={{}} liveMetricsMap={{}} initialYear={2026} />);
    expect(screen.getAllByText('Not confirmed').length).toBeGreaterThan(0);
    expect(screen.queryByText('TBA')).toBeNull();
  });
});
