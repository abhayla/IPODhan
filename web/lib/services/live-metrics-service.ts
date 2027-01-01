/**
 * Live Metrics Service
 *
 * Shared source of the persona's live decision data — latest total subscription —
 * for a set of IPOs, keyed by ipoId. Sourced from the real subscriptions table via
 * the cached findLatest repository method. A missing entry means no data yet
 * (never fabricated). A figure that can still change carries the time it was read
 * (OD-72, requirement 10.10); a final one carries none.
 *
 * Used by the home live tables and the listing pages' Open/Upcoming tabs.
 */

import { db } from '@/lib/db';
import { getRedisClient } from '@/lib/cache/redis-client';
import { SubscriptionRepository } from '@/lib/repositories/subscription-repository';
import { getSubscriptionFinality } from '@/lib/services/subscription-finality';
import { isShownAsFinal } from '@ipodhan/shared/utils/subscription-finality';

export interface LiveMetric {
  totalSubscription: number | null; // total subscription multiple (x)
  subscriptionAsAt: string | null; // ISO reading time of a figure that can still change
}

export type LiveMetricsMap = Record<string, LiveMetric>;

/**
 * The time to print beside a subscription reading: the source's own "as on" time where the row was stored
 * later, else the stored reading time (subscriptions.timestamp), never the fetch time. Null when the figure
 * is final or no time is stored.
 */
export async function subscriptionReadingAsAt(
  ipoId: string,
  reading: { id: string; timestamp: Date | string | null } | null | undefined,
  closeDate?: string | Date | null
): Promise<string | null> {
  if (!reading) return null;
  const finality = await getSubscriptionFinality(ipoId, reading.id);
  if (isShownAsFinal(finality, closeDate)) return null;
  const at = finality.readAt ?? reading.timestamp;
  if (!at) return null;
  const when = new Date(at);
  return Number.isNaN(when.getTime()) ? null : when.toISOString();
}

/**
 * Fetch latest subscription for the given IPO ids.
 * Best-effort: a per-IPO failure degrades to null for that IPO; the call itself
 * never throws into a page render path.
 */
export async function getLiveMetricsByIds(
  ipoIds: string[],
  closeDates: Record<string, string | Date | null> = {}
): Promise<LiveMetricsMap> {
  if (ipoIds.length === 0) return {};

  const subRepo = new SubscriptionRepository(db, getRedisClient());

  const toNum = (v: string | number | null | undefined): number | null => {
    if (v === null || v === undefined) return null;
    const n = typeof v === 'string' ? parseFloat(v) : v;
    return Number.isFinite(n) ? n : null;
  };

  const entries = await Promise.all(
    ipoIds.map(async (id): Promise<[string, LiveMetric]> => {
      const subscription = await subRepo.findLatest(id).catch(() => null);
      const totalSubscription = toNum(subscription?.totalSubscription ?? null);
      const subscriptionAsAt =
        totalSubscription === null ? null : await subscriptionReadingAsAt(id, subscription, closeDates[id]);
      return [id, { totalSubscription, subscriptionAsAt }];
    })
  );

  return Object.fromEntries(entries);
}
