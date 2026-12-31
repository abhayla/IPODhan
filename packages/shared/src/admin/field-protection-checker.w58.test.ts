/**
 * W-58 / W8-04 — a protection write is seen by the next check.
 *
 * `FieldProtectionService.isFieldProtected` once cached the status for an hour and relied on every
 * writer dropping the key; most did not. Field holds are now read from the database each time.
 *
 * These tests exercise the shared `FieldProtectionService` directly (the
 * canonical read+write path) rather than the Next.js route handlers, so they
 * stay fast/unit and framework-free.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FieldProtectionService } from './field-protection-checker';

function makeMockRedis(existingKeys: string[] = []) {
  const store = new Map<string, string>();
  return {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    setex: vi.fn(async (key: string, _ttl: number, value: string) => {
      store.set(key, value);
      return 'OK';
    }),
    del: vi.fn(async (...keys: string[]) => {
      for (const k of keys) store.delete(k);
      return keys.length;
    }),
    keys: vi.fn(async (pattern: string) => {
      const prefix = pattern.replace(/\*$/, '');
      return existingKeys.filter((k) => k.startsWith(prefix));
    }),
    __store: store,
  };
}

function makeMockDb(row: { isProtected: boolean; autoProtected?: boolean } | null) {
  return {
    select: vi.fn().mockReturnThis(),
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue(row ? [row] : []),
    insert: vi.fn().mockReturnThis(),
    values: vi.fn().mockReturnThis(),
    onConflictDoUpdate: vi.fn().mockResolvedValue({}),
    update: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
  } as any;
}

describe('W-58: protection write invalidates the field-protection Redis cache', () => {
  let redis: ReturnType<typeof makeMockRedis>;

  beforeEach(() => {
    redis = makeMockRedis();
  });

  it('isFieldProtected answers from the database after a write that dropped no cache key (W8-04)', async () => {
    const db = makeMockDb({ isProtected: false });
    const service = new FieldProtectionService(db, redis as any);
    expect((await service.isFieldProtected('ipo-1', 'financial_data', 'ronw')).isProtected).toBe(false);

    db.limit.mockResolvedValue([{ isProtected: true, autoProtected: false }]);

    expect((await service.isFieldProtected('ipo-1', 'financial_data', 'ronw')).isProtected).toBe(true);
    expect(redis.__store.has('protection:field:ipo-1:financial_data:ronw')).toBe(false);
  });

  it('invalidateProtectionCacheForIpo clears every field key for that IPO (bulk write)', async () => {
    redis = makeMockRedis([
      'protection:field:ipo-1:financial_data:ronw',
      'protection:field:ipo-1:financial_data:issueSize',
      'protection:field:ipo-1:ipos:lotSize',
    ]);
    const db = makeMockDb(null);
    const service = new FieldProtectionService(db, redis as any);

    await service.invalidateProtectionCacheForIpo('ipo-1');

    expect(redis.keys).toHaveBeenCalledWith('protection:field:ipo-1:*');
    expect(redis.del).toHaveBeenCalledWith(
      'protection:ipo_locked:ipo-1',
      'protection:field:ipo-1:financial_data:ronw',
      'protection:field:ipo-1:financial_data:issueSize',
      'protection:field:ipo-1:ipos:lotSize'
    );
  });

  it('invalidateProtectionCacheForIpo does NOT touch a different IPO\'s cache keys', async () => {
    redis = makeMockRedis([
      'protection:field:ipo-1:financial_data:ronw',
      'protection:field:ipo-2:financial_data:ronw',
    ]);
    const db = makeMockDb(null);
    const service = new FieldProtectionService(db, redis as any);

    await service.invalidateProtectionCacheForIpo('ipo-1');

    expect(redis.keys).toHaveBeenCalledWith('protection:field:ipo-1:*');
    const deletedKeys = redis.del.mock.calls[0];
    expect(deletedKeys).not.toContain('protection:field:ipo-2:financial_data:ronw');
    expect(deletedKeys).toContain('protection:field:ipo-1:financial_data:ronw');
  });
});
