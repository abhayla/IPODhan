import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ListingIndexClient } from '@/components/listing/ListingIndexClient';
import { markListingNotConfirmed } from '@/lib/services/listing-not-confirmed-rows';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/sme-ipos' }));

const row = (id: string, status: string) => ({
  id, slug: id, companyName: id, status, segment: 'SME', offeringType: 'IPO',
  openDate: '2026-06-26', closeDate: '2026-07-03', listingDate: '2026-07-06', priceRangeMin: 69, priceRangeMax: 69, issueSize: '288300000',
});

describe('OD-388 the hub list', () => {
  it('takes the listing date off a withdrawn IPO only, even when no row is unconfirmed', () => {
    const data = markListingNotConfirmed([row('twinkle', 'WITHDRAWN'), row('listed', 'LISTED')], new Set<string>());
    expect(data.map((d) => d.listingDate)).toEqual([null, '2026-07-06']);
  });

  it('says Withdrawn where the listing date would be', () => {
    const data = markListingNotConfirmed([row('twinkle', 'WITHDRAWN')], new Set<string>());
    render(<ListingIndexClient {...({ segmentLabel: 'SME', data, allTimeTotal: 1, gainsMap: {}, liveMetricsMap: {}, initialYear: 2026, asOf: '2026-12-26T00:00:00Z' } as never)} />);
    expect(screen.getAllByText('Withdrawn').length).toBeGreaterThan(0);
    expect(screen.queryByText(/6 Jul/)).toBeNull();
  });
});
