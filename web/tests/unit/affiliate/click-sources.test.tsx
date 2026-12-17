/**
 * E1677: every surface that sends a demat-referral click labels it with its own
 * source, and the track route accepts every label a surface can send.
 * Red on main: hubs sent 'homepage', the footer sent 'homepage', and the
 * /affiliates cards were plain links that recorded nothing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { NextRequest } from 'next/server';

vi.mock('@/components/affiliate/ZerodhaReferralBar', () => ({
  ZerodhaReferralBar: ({ source }: { source: string }) => <div data-testid="bar" data-source={source} />,
}));
vi.mock('@/components/listing/ListingIndexClient', () => ({ ListingIndexClient: () => <div /> }));
vi.mock('@/lib/services/listing-gains-service', () => ({ getListingGainsByIds: async () => ({}) }));
vi.mock('@/lib/services/live-metrics-service', () => ({ getLiveMetricsByIds: async () => ({}) }));
vi.mock('@/lib/services/mainboard-landing-service', () => ({
  getMainboardSummaryMetrics: async () => ({ totalIPOs: 0 }),
  getMainboardDetailedList: async () => ({ data: [] }),
}));
vi.mock('@/lib/services/sme-landing-service', () => ({
  getSMESummaryMetrics: async () => ({ totalIPOs: 0 }),
  getSMEDetailedList: async () => ({ data: [] }),
}));
vi.mock('next/image', () => ({ default: (p: { src: string; alt: string }) => <img src={p.src} alt={p.alt} /> }));
vi.mock('@/lib/db/index', () => ({ db: { insert: vi.fn(() => ({ values: vi.fn().mockResolvedValue({}) })) } }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn() } }));

import MainboardPage from '@/app/mainboard-ipos/page';
import SmePage from '@/app/sme-ipos/page';
import { ZerodhaFooterCta } from '@/components/affiliate/ZerodhaFooterCta';
import { BrokerGrid } from '@/components/affiliate/BrokerGrid';
import * as affiliateLinks from '@/lib/config/affiliate-links';
const AFFILIATE_CLICK_SOURCES: readonly string[] = (affiliateLinks as { AFFILIATE_CLICK_SOURCES?: readonly string[] }).AFFILIATE_CLICK_SOURCES ?? [];
import { POST } from '@/app/api/affiliate/track/route';

describe('referral click sources (E1677)', () => {
  beforeEach(() => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }) as unknown as typeof fetch;
  });

  it.each([
    ['/mainboard-ipos', MainboardPage],
    ['/sme-ipos', SmePage],
  ])('%s labels its referral bar listing_hub', async (_name, Page) => {
    render(await Page({ searchParams: Promise.resolve({}) }));
    expect(screen.getByTestId('bar')).toHaveAttribute('data-source', 'listing_hub');
  });

  it('footer button posts source footer', async () => {
    render(<ZerodhaFooterCta />);
    fireEvent.click(screen.getByRole('link', { name: /Open Zerodha account/ }));
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    const body = JSON.parse((global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body);
    expect(body).toMatchObject({ broker: 'zerodha', source: 'footer' });
  });

  it('/affiliates card click is recorded with source affiliates_page', async () => {
    render(<BrokerGrid brokers={[{ name: 'Zerodha', brokerId: 'zerodha', logo: null, ctaText: 'Open Zerodha account', ctaLink: 'https://signup.zerodha.com/?c=ZMPHZC' }]} />);
    fireEvent.click(screen.getByRole('link', { name: /Open Zerodha account/ }));
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    const [url, init] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('/api/affiliate/track');
    expect(JSON.parse(init.body)).toMatchObject({ broker: 'zerodha', source: 'affiliates_page' });
  });

  it.each([...AFFILIATE_CLICK_SOURCES])('route accepts source %s', async (source) => {
    const req = new Request('http://localhost/api/affiliate/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ broker: 'zerodha', source, ipoId: null }),
    });
    expect((await POST(req as unknown as NextRequest)).status).toBe(200);
  });

  it('lists exactly the five known surfaces', () => {
    expect([...AFFILIATE_CLICK_SOURCES].sort()).toEqual(['affiliates_page', 'footer', 'homepage', 'ipo_detail', 'listing_hub']);
  });
});
