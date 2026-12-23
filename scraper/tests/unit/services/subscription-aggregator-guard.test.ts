import { describe, expect, it, vi } from 'vitest';
import { createSubscriptionSnapshot } from '../../../src/services/data-persister.js';

vi.mock('../../../src/services/live-step-ledger.js', () => ({ recordLiveStep: vi.fn(async () => undefined) }));

// D59: once any exchange reading exists for an IPO, Chittorgarh's figure is never shown again.
const reading = {
  ipoCompanyName: 'Harit Industries Limited',
  qibSubscription: 12,
  niiSubscription: 9,
  retailSubscription: 7,
  totalSubscription: 9.5,
  timestamp: new Date(),
};

const repo = (scope: string | null) => ({
  findLatest: vi.fn(async () => ({ totalSubscription: '2.00', scope })),
  createSnapshot: vi.fn(async () => ({ id: 'snap-1' })),
});

describe('subscription door -- an aggregator never follows an exchange reading (D59)', () => {
  it.each(['BSE_ONLY', 'NSE_ONLY', 'CONSOLIDATED'])('refuses CHITTORGARH after a %s reading, even a higher figure', async (scope) => {
    const r = repo(scope);
    expect(await createSubscriptionSnapshot(r as never, 'ipo-1', reading as never, { source: 'CHITTORGARH' })).toBeNull();
    expect(r.createSnapshot).not.toHaveBeenCalled();
  });

  it('still takes an exchange reading after an exchange reading', async () => {
    const r = repo('BSE_ONLY');
    await createSubscriptionSnapshot(r as never, 'ipo-1', reading as never, { source: 'BSE' });
    expect(r.createSnapshot).toHaveBeenCalled();
  });

  it('takes an aggregator figure when no exchange has been read', async () => {
    const r = repo(null);
    await createSubscriptionSnapshot(r as never, 'ipo-1', reading as never, { source: 'CHITTORGARH' });
    expect(r.createSnapshot).toHaveBeenCalled();
  });
});
