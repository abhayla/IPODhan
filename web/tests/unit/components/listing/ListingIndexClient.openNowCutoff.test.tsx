/**
 * The "Open now" stat counts the same rows as the Open section, so it drops an IPO at the bidding cut-off of its
 * close day (OD-220), not at midnight.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { useRouter, usePathname } from 'next/navigation';
import { ListingIndexClient } from '@/components/listing/ListingIndexClient';
import { useAdminSession } from '@/hooks/useAdminSession';
import type { IPO } from '@/lib/db/types';

vi.mock('@/hooks/useAdminSession');
vi.mock('next/navigation', () => ({ useRouter: vi.fn(), usePathname: vi.fn() }));

const data = [
  {
    id: 'a', slug: 'a', companyName: 'Closing Co', status: 'OPEN',
    openDate: '2026-12-11', closeDate: '2026-12-15', listingDate: '2026-12-22',
    segment: 'MAINBOARD', offeringType: 'IPO', sector: null,
  },
] as unknown as IPO[];

describe('Open now stat follows the cut-off', () => {
  beforeEach(() => {
    (useRouter as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ push: vi.fn(), replace: vi.fn() });
    (usePathname as unknown as ReturnType<typeof vi.fn>).mockReturnValue('/mainboard-ipos');
    vi.mocked(useAdminSession).mockReturnValue({ isAdmin: false, loading: false });
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => vi.useRealTimers());

  const openNow = async (iso: string) => {
    vi.setSystemTime(new Date(iso));
    const { container, unmount } = render(
      <ListingIndexClient segmentLabel="Mainboard" data={data} allTimeTotal={1} gainsMap={{}} liveMetricsMap={{}} initialYear={2026} asOf={iso} />
    );
    const label = await screen.findAllByText('Open now');
    const value = (label[0].parentElement?.textContent ?? '').replace('Open now', '').trim();
    const section = container.querySelector('section#open');
    const rows = section ? within(section as HTMLElement).queryAllByText('Closing Co').length : 0;
    unmount();
    return { value, rows };
  };

  it('counts the IPO at 16:59 IST and not at 17:01 IST on its close day', async () => {
    const before = await openNow('2026-12-15T11:29:00Z');
    expect(before.value).toBe('1');
    expect(before.rows).toBeGreaterThan(0);
    const after = await openNow('2026-12-15T11:31:00Z');
    expect(after.value).toBe('0');
    expect(after.rows).toBe(0);
  });
});

describe('open list reading time (requirement 10.10)', () => {
  beforeEach(() => {
    (useRouter as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ push: vi.fn(), replace: vi.fn() });
    (usePathname as unknown as ReturnType<typeof vi.fn>).mockReturnValue('/mainboard-ipos');
    vi.mocked(useAdminSession).mockReturnValue({ isAdmin: false, loading: false });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T06:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  const show = (subscriptionAsAt: string | null) =>
    render(
      <ListingIndexClient segmentLabel="Mainboard" data={data} allTimeTotal={1} gainsMap={{}} initialYear={2026} asOf="2026-12-15T06:00:00Z"
        liveMetricsMap={{ a: { totalSubscription: 8.51, subscriptionAsAt } }} />
    );

  it('states when the figure was read', () => {
    show('2026-12-15T05:30:00.000Z');
    expect(screen.getAllByText('As at 11:00 AM, 15 Dec').length).toBeGreaterThan(0);
  });

  it('claims no time when none is given', () => {
    show(null);
    expect(screen.queryByText(/As at \d/)).not.toBeInTheDocument();
  });
});
