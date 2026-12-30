import { describe, it, expect, vi } from 'vitest';
import { createSubscriptionSnapshot } from '../../../src/services/data-persister.js';
import type { ScrapedSubscription } from '../../../src/utils/validators.js';

// Requirement 1.28: the final pass has ruled that two days repeated the lower total, so the guard lets it in.
const lower = { ipoCompanyName: 'A Ltd', totalSubscription: 9.4248, qibSubscription: 1, niiSubscription: 11.85, retailSubscription: 2, timestamp: new Date().toISOString() } as ScrapedSubscription;

const write = async (lowerRepeatedAfterClose: boolean) => {
  const createSnapshot = vi.fn(async () => ({ id: 'snap-1' }));
  const repo = {
    findIssueContext: async () => null,
    findLatest: async () => ({ id: 'snap-0', totalSubscription: '9.44', scope: null }),
    findShown: async () => null,
    hasExchangeReading: async () => false,
    createSnapshot,
    db: {},
  };
  await createSubscriptionSnapshot(repo as never, 'ipo-a', lower, {
    mustBeShown: true,
    lowerRepeatedAfterClose,
    fieldSources: { trackFieldUpdate: vi.fn(), findByField: vi.fn(async () => null) } as never,
  });
  return createSnapshot.mock.calls.length;
};

describe('createSubscriptionSnapshot with a lower total', () => {
  it('stores it for the final pass', async () => {
    expect(await write(true)).toBe(1);
  });
  it('still refuses it from every other caller', async () => {
    expect(await write(false)).toBe(0);
  });
});
