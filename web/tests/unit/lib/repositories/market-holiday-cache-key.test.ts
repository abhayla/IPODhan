/**
 * E-holiday-list-wrong: GET /api/market-holidays cached under the bare key `market_holidays`, which
 * the invalidation pattern `market_holidays:*` never matched, so a corrected list stayed hidden for
 * the 30-day TTL.
 */
import { describe, it, expect, vi } from 'vitest';
import { MarketHolidayRepository } from '@/lib/repositories/market-holiday-repository';

function makeDb() {
  const chain: any = { from: () => chain, where: () => chain, orderBy: () => Promise.resolve([]) };
  return { select: () => chain } as any;
}

function makeStoringRedis() {
  const store = new Map<string, string>();
  return {
    store,
    get: vi.fn(async (k: string) => store.get(k) ?? null),
    setex: vi.fn(async (k: string, _ttl: number, v: string) => void store.set(k, v)),
    set: vi.fn(async (k: string, v: string) => void store.set(k, v)),
    del: vi.fn(async (...ks: string[]) => ks.filter((k) => store.delete(k)).length),
    keys: vi.fn(async (pattern: string) => {
      const re = new RegExp(`^${pattern.split('*').join('.*')}$`);
      return [...store.keys()].filter((k) => re.test(k));
    }),
  } as any;
}

describe('web MarketHolidayRepository cache invalidation', () => {
  it('drops the list the API route caches for a request with no query', async () => {
    const redis = makeStoringRedis();
    const repo = new MarketHolidayRepository(makeDb(), redis);
    await repo.findAll({ year: undefined, exchange: 'ALL', upcoming: false });
    expect(redis.store.size).toBe(1);

    await repo.invalidateHolidayCache();

    expect([...redis.store.keys()]).toEqual([]);
  });
});
