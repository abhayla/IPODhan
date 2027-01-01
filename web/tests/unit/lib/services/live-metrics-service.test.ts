/** Requirement 10.10 (OD-72): a subscription figure that can still change carries the time it was read. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getLiveMetricsByIds } from '@/lib/services/live-metrics-service';
import { getSubscriptionFinality } from '@/lib/services/subscription-finality';

const findLatest = vi.fn();
vi.mock('@/lib/db', () => ({ db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: () => ({}) }));
vi.mock('@/lib/repositories/subscription-repository', () => ({
  SubscriptionRepository: class { findLatest = findLatest; },
}));
vi.mock('@/lib/services/subscription-finality', () => ({ getSubscriptionFinality: vi.fn() }));

const reading = { id: 's1', totalSubscription: '8.51', timestamp: new Date('2027-01-07T11:30:00Z') };

describe('getLiveMetricsByIds reading time', () => {
  beforeEach(() => {
    findLatest.mockResolvedValue(reading);
    vi.mocked(getSubscriptionFinality).mockResolvedValue({ state: 'unconfirmed' });
  });

  it('gives the stored reading time of a figure that can still change', async () => {
    const map = await getLiveMetricsByIds(['a']);
    expect(map.a).toEqual({ totalSubscription: 8.51, subscriptionAsAt: '2027-01-07T11:30:00.000Z' });
  });

  it("prefers the source's own time when the row was stored later", async () => {
    vi.mocked(getSubscriptionFinality).mockResolvedValue({ state: 'unconfirmed', readAt: '2027-01-07T11:00:00Z' });
    expect((await getLiveMetricsByIds(['a'])).a.subscriptionAsAt).toBe('2027-01-07T11:00:00.000Z');
  });

  it('gives no time for a final figure', async () => {
    vi.mocked(getSubscriptionFinality).mockResolvedValue({ state: 'confirmed' });
    expect((await getLiveMetricsByIds(['a'])).a).toEqual({ totalSubscription: 8.51, subscriptionAsAt: null });
  });

  it('claims no time when none is stored or there is no reading', async () => {
    findLatest.mockResolvedValue({ ...reading, timestamp: null });
    expect((await getLiveMetricsByIds(['a'])).a.subscriptionAsAt).toBeNull();
    findLatest.mockResolvedValue(null);
    expect((await getLiveMetricsByIds(['a'])).a).toEqual({ totalSubscription: null, subscriptionAsAt: null });
  });
});
