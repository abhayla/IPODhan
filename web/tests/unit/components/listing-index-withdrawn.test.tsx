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
  it('prints no listing date for a withdrawn or an awaited IPO, and says why', () => {
    const data = markListingNotConfirmed([row('twinkle', 'WITHDRAWN'), row('awaited', 'CLOSED'), row('listed', 'LISTED')], new Set<string>(), '2026-12-26');
    expect(data.map((d) => d.listingDate)).toEqual([null, null, '2026-07-06']);
    render(<ListingIndexClient {...({ segmentLabel: "SME", data, allTimeTotal: 3, gainsMap: {}, liveMetricsMap: {}, initialYear: 2026, asOf: "2026-12-26T00:00:00Z" } as never)} />);
    expect(screen.getAllByText('Withdrawn').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Awaited').length).toBeGreaterThan(0);
  });
});
