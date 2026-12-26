import { describe, it, expect, vi } from 'vitest';

/** A read that fails must reach a caller that asks for it, not turn into an empty answer. */
const { down } = vi.hoisted(() => ({
  down: () => {
    throw new Error('db down');
  },
}));
vi.mock('@/lib/db/index', () => ({ db: {} }));
vi.mock('@/lib/db', () => ({ db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: down }));
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

import { loadListingNotConfirmedIds } from '@/lib/services/listing-not-confirmed-rows';
import { readTimeValuationFor } from '@/lib/services/read-time-valuation';

const executor = { execute: async () => down() } as unknown as Parameters<typeof loadListingNotConfirmedIds>[0];
const ipo = { id: 'a' } as Parameters<typeof readTimeValuationFor>[0];

describe('strict reads', () => {
  it('the listing-not-confirmed read throws only when asked to', async () => {
    expect(await loadListingNotConfirmedIds(executor)).toEqual(new Set());
    await expect(loadListingNotConfirmedIds(executor, new Date(), true)).rejects.toThrow('db down');
  });

  it('the valuation read throws only when asked to', async () => {
    expect(await readTimeValuationFor(ipo)).toEqual({ marketCapCr: null, peRatio: null });
    await expect(readTimeValuationFor(ipo, undefined, true)).rejects.toThrow('db down');
  });
});
