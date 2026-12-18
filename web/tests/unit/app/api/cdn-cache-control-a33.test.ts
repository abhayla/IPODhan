/**
 * A33: the scraper cannot purge the CDN, so /api/registrars and
 * /api/market-holidays must not be cached for days. A corrected row has to
 * reach readers within minutes.
 */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/db/index', () => ({ db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: vi.fn(() => ({})) }));
vi.mock('@/lib/repositories/registrar-repository', () => ({
  RegistrarRepository: class {
    findAll = async () => [];
    search = async () => [];
  },
}));
vi.mock('@/lib/repositories/market-holiday-repository', () => ({
  MarketHolidayRepository: class {
    findAll = async () => [];
  },
}));

const MAX_SECONDS = 600;

function maxAge(header: string | null): number {
  const m = /(?:^|,\s*)s-maxage=(\d+)/.exec(header ?? '') ?? /max-age=(\d+)/.exec(header ?? '');
  return m ? Number(m[1]) : Infinity;
}

describe('A33 CDN lifetime of scraper-fed lists', () => {
  it('/api/registrars is shared-cached for at most 10 minutes', async () => {
    const { GET } = await import('@/app/api/registrars/route');
    const res = await GET(new NextRequest('http://localhost:3000/api/registrars'));
    expect(res.status).toBe(200);
    expect(maxAge(res.headers.get('cache-control'))).toBeLessThanOrEqual(MAX_SECONDS);
  });

  it('/api/market-holidays is shared-cached for at most 10 minutes', async () => {
    const { GET } = await import('@/app/api/market-holidays/route');
    const res = await GET(new NextRequest('http://localhost:3000/api/market-holidays'));
    expect(res.status).toBe(200);
    expect(maxAge(res.headers.get('cache-control'))).toBeLessThanOrEqual(MAX_SECONDS);
  });
});
