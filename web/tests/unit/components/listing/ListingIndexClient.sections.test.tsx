/**
 * Hub pages show stacked Upcoming / Open / Closed / Listed sections (no tabs),
 * each with a count and an anchor id, instead of opening on an "All" tab.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { useRouter, usePathname } from 'next/navigation';
import { ListingIndexClient } from '@/components/listing/ListingIndexClient';
import { useAdminSession } from '@/hooks/useAdminSession';
import type { IPO } from '@/lib/db/types';

vi.mock('@/hooks/useAdminSession');
vi.mock('next/navigation', () => ({ useRouter: vi.fn(), usePathname: vi.fn() }));

const day = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};
const mk = (id: string, status: string, open: number, close: number, listing: number | null) =>
  ({
    id,
    slug: id,
    companyName: `Co ${id}`,
    status,
    openDate: day(open),
    closeDate: day(close),
    listingDate: listing === null ? null : day(listing),
    segment: 'MAINBOARD',
    offeringType: 'IPO',
    sector: null,
  }) as unknown as IPO;

const data = [
  mk('up1', 'UPCOMING', 5, 7, 12),
  mk('up2', 'UPCOMING', 2, 4, 9),
  mk('open1', 'OPEN', -1, 2, 7),
  mk('closed1', 'CLOSED', -6, -3, 1),
  mk('old1', 'CLOSED', -200, -197, null),
  mk('list1', 'LISTED', -40, -37, -33),
  mk('wd1', 'WITHDRAWN', -3, -1, null),
];

describe('ListingIndexClient sections', () => {
  beforeEach(() => {
    (useRouter as unknown as ReturnType<typeof vi.fn>).mockReturnValue({ push: vi.fn(), replace: vi.fn() });
    (usePathname as unknown as ReturnType<typeof vi.fn>).mockReturnValue('/mainboard-ipos');
    vi.mocked(useAdminSession).mockReturnValue({ isAdmin: false, loading: false });
  });
  afterEach(() => vi.restoreAllMocks());

  const view = () =>
    render(
      <ListingIndexClient segmentLabel="Mainboard" data={data} allTimeTotal={6} gainsMap={{}} liveMetricsMap={{}} initialYear={2026} asOf={new Date().toISOString()} />
    );

  it('renders four anchored sections and no tabs', () => {
    const { container } = view();
    for (const id of ['upcoming', 'open', 'closed', 'listed']) {
      expect(container.querySelector(`section#${id}`)).not.toBeNull();
    }
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('puts each IPO in its own section, soonest upcoming first, old closed rows in Listed', () => {
    const { container } = view();
    const text = (id: string) => container.querySelector(`section#${id}`)!.textContent ?? '';
    expect(text('upcoming')).toContain('Co up1');
    expect(text('upcoming').indexOf('Co up2')).toBeLessThan(text('upcoming').indexOf('Co up1'));
    expect(text('open')).toContain('Co open1');
    expect(text('closed')).toContain('Co closed1');
    expect(text('closed')).not.toContain('Co old1');
    expect(text('listed')).toContain('Co old1');
    expect(text('listed')).toContain('Co list1');
    expect(text('listed')).toContain('Co wd1');
  });

  it('counts only truly listed IPOs in the Listed stat', () => {
    view();
    const stat = screen.getByText('Listed 2026').parentElement as HTMLElement;
    expect(stat.textContent).toMatch(/Listed 20261$/);
  });

  it('shows a count and a jump link for every section', () => {
    view();
    const nav = screen.getByRole('navigation', { name: /Mainboard IPO sections/ });
    expect(within(nav).getByRole('link', { name: /Upcoming\s*2/ })).toHaveAttribute('href', '#upcoming');
    expect(within(nav).getByRole('link', { name: /Closed\s*1/ })).toHaveAttribute('href', '#closed');
  });

  it('the Year select offers the selected year even when it is later than the process start year (1 Jan IST)', () => {
    const { container } = render(
      <ListingIndexClient segmentLabel="Mainboard" data={data} allTimeTotal={6} gainsMap={{}} liveMetricsMap={{}} initialYear={new Date().getFullYear() + 1} asOf={new Date().toISOString()} />
    );
    const select = container.querySelector('select#listing-year') as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toContain(String(new Date().getFullYear() + 1));
    expect(select.value).toBe(String(new Date().getFullYear() + 1));
  });

  it('never builds more options for a huge ?year= value than five years ahead', () => {
    const { container } = render(
      <ListingIndexClient segmentLabel="Mainboard" data={data} allTimeTotal={6} gainsMap={{}} liveMetricsMap={{}} initialYear={10000000} asOf={new Date().toISOString()} />
    );
    const select = container.querySelector('select#listing-year') as HTMLSelectElement;
    expect(select.options.length).toBeLessThan(20);
  });
});
