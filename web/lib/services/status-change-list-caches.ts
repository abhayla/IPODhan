/**
 * Reader list caches to clear when an IPO changes status.
 *
 * A status change moves an IPO between lists: OPEN to CLOSED leaves the open list, CLOSED to LISTED
 * enters /history. The status updater used to clear only `ipo:list:*`, so the history cache (24 h)
 * kept the old membership: on 2026-12-13 staging answered 370 rows at the default page size and 371
 * at any other. The patterns come from `getIPOInvalidationKeys`, the one list every other write
 * path already uses, so a new reader cache added there is cleared here too.
 */
import { getIPOInvalidationKeys } from '@/lib/cache/cache-keys';

export interface PatternRedis {
  keys(pattern: string): Promise<string[]>;
  del(...keys: string[]): Promise<unknown>;
}

export function statusChangeListCachePatterns(): string[] {
  return getIPOInvalidationKeys('').filter((key) => key.endsWith(':*'));
}

/** Clears every list-shaped reader cache. Never throws: a failed clear is logged with its cause. */
export async function clearListCachesAfterStatusChange(redis: PatternRedis): Promise<string[]> {
  const failed: string[] = [];
  for (const pattern of statusChangeListCachePatterns()) {
    try {
      const keys = await redis.keys(pattern);
      if (keys.length > 0) await redis.del(...keys);
    } catch (error) {
      failed.push(pattern);
      console.error(`[Status Updater] List cache invalidation failed for ${pattern}:`, error);
    }
  }
  return failed;
}
