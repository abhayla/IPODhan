// R-PR2171 W2, W3, W6, W7, W9 (row E-final-subscription-time-label): when a reading may be called final,
// and which time and source the mark keeps.
import { describe, it, expect } from 'vitest';
import { subscriptionFinality, SUBSCRIPTION_CONFIRMED_METHOD } from '../../../../packages/shared/src/utils/subscription-finality';
import { confirmReading, isLaterIstDay, isSettled, markReading, type MarkStore } from '../../../src/services/final-subscription-marks.js';
import { buildFinalSubscriptionPassDeps, FINAL_PASS_REASK_DAYS, runFinalSubscriptionPass, type FinalPassDeps } from '../../../src/scheduler/final-subscription-pass.js';
import { transformActiveCategorySubscription } from '../../../src/scrapers/nse-subscription-parser.js';

const store = (prior?: { source: string; dataLineage: object }) => {
  const written: Array<{ source: string; dataLineage: Record<string, unknown> }> = [];
  const s: MarkStore = {
    findByField: async () => written.at(-1) ?? prior,
    trackFieldUpdate: async (i) => void written.push(i as never),
  };
  return { s, written };
};

describe('isLaterIstDay (W2)', () => {
  it('is false on the close day in India, true from the next IST midnight', () => {
    expect(isLaterIstDay('2026-12-10', new Date('2026-12-10T18:29:00Z'))).toBe(false); // 23:59 IST
    expect(isLaterIstDay('2026-12-10', new Date('2026-12-10T18:31:00Z'))).toBe(true); // 00:01 IST on the 11th
  });
});

describe('confirmReading', () => {
  it('keeps the source time of the reading it confirms (W9)', async () => {
    const { s, written } = store();
    await markReading(s, 'ipo', 'NSE', 'snap', '2026-12-10T11:30:00.000Z');
    await confirmReading(s, 'ipo', 'NSE', 'snap');
    expect(written.at(-1)!.dataLineage).toEqual({ method: SUBSCRIPTION_CONFIRMED_METHOD, snapshotId: 'snap', readAt: '2026-12-10T11:30:00.000Z' });
  });

  it("does not relabel Chittorgarh's categories as the exchange's (W7)", async () => {
    const lineage = { method: 'CHITTORGARH_VALUE_FILL', snapshotId: 'snap', asOn: '2026-12-10T12:23:00.000Z' };
    const { s, written } = store({ source: 'CHITTORGARH', dataLineage: lineage });
    await confirmReading(s, 'ipo', 'NSE', 'snap');
    expect(written.at(-1)).toMatchObject({ source: 'CHITTORGARH', dataLineage: { ...lineage, exchangeAgreed: 'NSE' } });
    const finality = subscriptionFinality(written.at(-1), 'snap');
    expect(finality).toMatchObject({ state: 'chittorgarh', asOn: lineage.asOn });
    expect(isSettled(finality)).toBe(true);
  });
});

describe('the pass on an answer with no exchange time (W3)', () => {
  it('marks an NSE answer without updateTime as timed by us', () => {
    const rows = [{ srNo: null, category: 'Total', noOfTotalMeant: '2.00', noOfSharesBid: '200', noOfShareOffered: '100' }];
    const untimed = transformActiveCategorySubscription({ dataList: rows } as never, 'X', 'X Ltd');
    expect(untimed?.fetchTimed).toBe(true);
    const timed = transformActiveCategorySubscription({ dataList: rows, updateTime: 'Updated as on 10-Dec-2026 17:00:00' } as never, 'X', 'X Ltd');
    expect(timed?.fetchTimed).toBeUndefined();
  });

  it('does not call a figure final on the strength of it', async () => {
    const confirmed: string[] = [];
    const deps: FinalPassDeps = {
      heldCorrection: vi.fn().mockResolvedValue(null),
      holdCorrection: vi.fn().mockResolvedValue(undefined),
      loadCandidates: async () => [{ id: 'a', companyName: 'X', symbol: 'X', closeDate: '2026-12-10' }],
      isDone: async () => false,
      claimAttempt: async () => 1,
      markDone: async () => {},
      fetchFinal: async () => ({ ipoCompanyName: 'X', totalSubscription: 2, timestamp: '2026-12-11T05:00:00Z', fetchTimed: true }),
      latest: async () => ({ id: 'snap', total: 2, at: '2026-12-10T12:00:00Z', hasShares: false, confirmed: false }),
      confirm: async (_c, id) => void confirmed.push(id),
      persist: async () => 'new',
      isProtected: async () => false,
    };
    const { items } = await runFinalSubscriptionPass(deps, new Date('2026-12-11T05:00:00Z'));
    expect(confirmed).toEqual([]);
    expect(items[0].outcome).toBe('SUPPRESSED');
  });
});

describe('the attempt count (W6)', () => {
  it('lives longer than the whole re-ask window', async () => {
    let ttl = 0;
    const deps = buildFinalSubscriptionPassDeps({
      db: {} as never,
      redis: { get: async () => null, set: async () => 'OK', incr: async () => 1, expire: async (_k, s) => void (ttl = s), setIfAbsent: async () => true },
    } as never);
    await deps.claimAttempt('a');
    expect(ttl).toBeGreaterThan(FINAL_PASS_REASK_DAYS * 86_400);
  });
});
