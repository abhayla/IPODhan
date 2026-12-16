import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const sets = new Map<string, number>();
const warn = vi.fn();
vi.mock('@/lib/cache/redis-client', () => ({
  getRedisClient: () => ({
    eval: async (_s: string, _n: number, key: string, _now: string, _w: string, limit: string) => {
      const count = (sets.get(key) ?? 0) + 1;
      if (count > Number(limit)) return [0, count - 1, 0];
      sets.set(key, count);
      return [1, count, 0];
    },
  }),
}));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: (...a: unknown[]) => warn(...a), debug: vi.fn(), info: vi.fn() } }));

import { rateLimiter } from '@/lib/middleware/rate-limiter';

const limiter = rateLimiter({ maxRequests: 3, windowSeconds: 60 });
const req = (headers: Record<string, string>) => new NextRequest('http://localhost/api/x', { headers });

describe('rate limiter keys on a trusted address', () => {
  beforeEach(() => {
    sets.clear();
    warn.mockReset();
  });

  it('a caller rotating X-Forwarded-For behind one real address still hits the limit', async () => {
    const results: number[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await limiter(req({ 'cf-connecting-ip': '198.51.100.7', 'x-forwarded-for': `10.0.0.${i}` }));
      results.push(r ? r.status : 200);
    }
    expect(results).toEqual([200, 200, 200, 429, 429]);
  });

  it('with no trusted header it counts the last hop, not the caller-written first entry', async () => {
    const results: number[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await limiter(req({ 'x-forwarded-for': `6.6.6.${i}, 9.9.9.9` }));
      results.push(r ? r.status : 200);
    }
    expect(results).toEqual([200, 200, 200, 429, 429]);
  });

  it('with no address at all it allows the request, counts nothing and logs the gap', async () => {
    for (let i = 0; i < 6; i++) expect(await limiter(req({}))).toBeNull();
    expect(sets.size).toBe(0);
    expect(warn).toHaveBeenCalled();
  });
});
