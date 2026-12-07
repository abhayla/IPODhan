/**
 * Live Metrics Service
 *
 * Shared source of the persona's live decision data — total subscription — for a
 * set of IPOs, keyed by ipoId. Sourced from the real subscriptions table via the
 * cached findLatest repository method. A missing entry means no data yet (never
 * fabricated). Grey market premium is not published (OD-172, SEBI PR No. 76/2026).
 *
 * Used by the home live tables and the listing pages' Open/Upcoming tabs.
 */

import { db } from '@/lib/db';
import { getRedisClient } from '@/lib/cache/redis-client';
import { SubscriptionRepository } from '@/lib/repositories/subscription-repository';

export interface LiveMetric {
  totalSubscription: number | null; // total subscription multiple (x)
}

export type LiveMetricsMap = Record<string, LiveMetric>;

/**
 * Fetch latest subscription for the given IPO ids.
 * Best-effort: a per-IPO failure degrades to null for that IPO; the call itself
 * never throws into a page render path.
 */
export async function getLiveMetricsByIds(ipoIds: string[]): Promise<LiveMetricsMap> {
  if (ipoIds.length === 0) return {};

  const redis = getRedisClient();
  const subRepo = new SubscriptionRepository(db, redis);

  const toNum = (v: string | number | null | undefined): number | null => {
    if (v === null || v === undefined) return null;
    const n = typeof v === 'string' ? parseFloat(v) : v;
    return Number.isFinite(n) ? n : null;
  };

  const entries = await Promise.all(
    ipoIds.map(async (id): Promise<[string, LiveMetric]> => {
      const subscription = await subRepo.findLatest(id).catch(() => null);
      return [id, { totalSubscription: toNum(subscription?.totalSubscription ?? null) }];
    })
  );

  return Object.fromEntries(entries);
}
