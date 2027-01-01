import { describe, it, expect, vi, beforeEach } from 'vitest';

const findBySlug = vi.fn();
const limiter = vi.fn();
vi.mock('@/lib/middleware/rate-limiter', () => ({ searchRateLimiter: (r: unknown) => limiter(r) }));
vi.mock('@/lib/db/index', () => ({ db: {} }));
vi.mock('@/lib/services/subscription-finality', () => ({ getSubscriptionFinality: async () => ({ state: 'unconfirmed' }) }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: () => ({}) }));
vi.mock('@/lib/repositories/ipo-repository', () => ({ IPORepository: class { findBySlug = findBySlug; } }));

import { GET } from '@/app/api/ipos/watchlist/route';
import { NextRequest } from 'next/server';

const call = (qs: string) => GET(new NextRequest(`http://localhost/api/ipos/watchlist${qs}`));
const row = (slug: string, over: Record<string, unknown> = {}) => ({
  slug, companyName: slug.toUpperCase(), offeringType: 'IPO', status: 'LISTED',
  openDate: '2025-01-02', closeDate: '2025-01-06', listingDate: '2025-01-10',
  subscriptions: [{ totalSubscription: '12.5' }], ...over,
});

describe('GET /api/ipos/watchlist', () => {
  beforeEach(() => {
    findBySlug.mockReset();
    limiter.mockReset();
    limiter.mockResolvedValue(null);
  });

  it('returns slim card data, including a listed IPO the home page no longer shows', async () => {
    findBySlug.mockImplementation(async (s: string) => (s === 'old-one' ? row('old-one') : null));
    const json = await (await call('?slugs=old-one,gone')).json();
    expect(json.data).toEqual([
      { slug: 'old-one', companyName: 'OLD-ONE', status: 'LISTED', openDate: '2025-01-02', closeDate: '2025-01-06', listingDate: '2025-01-10', totalSubscription: 12.5, totalSubscriptionAsAt: null },
    ]);
  });

  it('gives an open IPO the reading time of its figure (requirement 10.10)', async () => {
    findBySlug.mockResolvedValue(row('open-one', { status: 'OPEN', subscriptions: [{ totalSubscription: '2', timestamp: '2027-01-07T11:30:00.000Z' }] }));
    const json = await (await call('?slugs=open-one')).json();
    expect(json.data[0].totalSubscriptionAsAt).toBe('2027-01-07T11:30:00.000Z');
  });

  it('leaves out non-IPO offerings and ignores malformed or too many slugs', async () => {
    findBySlug.mockImplementation(async (s: string) => row(s, s === 'an-ncd' ? { offeringType: 'NCD' } : {}));
    const json = await (await call('?slugs=an-ncd,ok-one,<script>,Bad%20Slug')).json();
    expect(json.data.map((d: { slug: string }) => d.slug)).toEqual(['ok-one']);
    expect(findBySlug).toHaveBeenCalledTimes(2);
    const many = Array.from({ length: 40 }, (_, i) => `s${i}`).join(',');
    findBySlug.mockClear();
    await call(`?slugs=${many}`);
    expect(findBySlug).toHaveBeenCalledTimes(20);
  });

  it('answers an empty list without touching the repository when no slug is given', async () => {
    const json = await (await call('')).json();
    expect(json.data).toEqual([]);
    expect(findBySlug).not.toHaveBeenCalled();
  });

  it('answers 429 and does no lookup when the caller is over the limit', async () => {
    limiter.mockResolvedValue(new Response('{"error":"rate_limit_exceeded"}', { status: 429 }));
    const res = await call('?slugs=a-b');
    expect(res.status).toBe(429);
    expect(findBySlug).not.toHaveBeenCalled();
  });
});
