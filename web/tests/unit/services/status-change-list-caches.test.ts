import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  clearListCachesAfterStatusChange,
  statusChangeListCachePatterns,
} from '@/lib/services/status-change-list-caches';

/**
 * A status change moves an IPO between lists. CLOSED to LISTED puts it on /history, whose cache
 * lives 24 hours; clearing only `ipo:list:*` left that page one IPO short (staging, 2026-12-13:
 * total 370 at limit=20, 371 at limit=19 and 21).
 */
describe('list caches cleared after a status change', () => {
  it('covers the history, listings, search and fuzzy caches, not only ipo:list', () => {
    const patterns = statusChangeListCachePatterns();
    for (const expected of ['ipo:list:*', 'ipos:history:*', 'ipo:listings:*', 'ipo:search:*', 'ipo:fuzzy:*']) {
      expect(patterns).toContain(expected);
    }
    expect(patterns.every((p) => p.endsWith(':*'))).toBe(true);
  });

  it('deletes the keys found under every pattern', async () => {
    const store: Record<string, string[]> = {
      'ipo:list:*': ['ipo:list:a'],
      'ipos:history:*': ['ipos:history:all:all:all:listingDate:desc:1:20'],
    };
    const redis = {
      keys: vi.fn(async (pattern: string) => store[pattern] ?? []),
      del: vi.fn(async () => 1),
    };

    const failed = await clearListCachesAfterStatusChange(redis);

    expect(failed).toEqual([]);
    expect(redis.del).toHaveBeenCalledWith('ipos:history:all:all:all:listingDate:desc:1:20');
    expect(redis.del).toHaveBeenCalledWith('ipo:list:a');
  });

  it('keeps going when one pattern fails and reports which one', async () => {
    const redis = {
      keys: vi.fn(async (pattern: string) => {
        if (pattern === 'ipo:list:*') throw new Error('redis down');
        return [`${pattern.slice(0, -1)}x`];
      }),
      del: vi.fn(async () => 1),
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const failed = await clearListCachesAfterStatusChange(redis);

    expect(failed).toEqual(['ipo:list:*']);
    expect(redis.del).toHaveBeenCalledWith('ipos:history:x');
    spy.mockRestore();
  });

  it('the status updater calls the shared clear (no private ipo:list-only clear)', () => {
    const source = readFileSync(join(__dirname, '../../../lib/services/status-updater-service.ts'), 'utf8');
    expect(source).toContain('clearListCachesAfterStatusChange(redis)');
    expect(source).not.toMatch(/redis\.keys\('ipo:list:\*'\)/);
  });
});
