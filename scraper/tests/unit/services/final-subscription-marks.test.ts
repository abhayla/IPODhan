// R-PR2171 W2, W3, W6, W7, W9 (row E-final-subscription-time-label): when a reading may be called final,
// and which time and source the mark keeps.
import { describe, it, expect } from 'vitest';
import { subscriptionFinality, SUBSCRIPTION_CONFIRMED_METHOD } from '../../../../packages/shared/src/utils/subscription-finality';
import { confirmReading, isLaterIstDay, isUntimedReading, isSettled, isTimedAfterExchangeClose, markReading, type MarkStore } from '../../../src/services/final-subscription-marks.js';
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

describe('isTimedAfterExchangeClose (E-final-pass-gaps-30dec)', () => {
  it.each([
    ['2026-12-30T12:33:00Z', false], // 18:03 IST
    ['2026-12-30T13:29:59Z', false],
    ['2026-12-30T13:30:00Z', true], // 19:00 IST
    ['2026-12-31T04:00:00Z', true],
  ])('reading at %s: %s', (at, expected) => {
    expect(isTimedAfterExchangeClose('2026-12-30', at)).toBe(expected);
  });

  it('a later reading drops the no-exchange-time note of an earlier one', async () => {
    const { s, written } = store({ source: 'NSE', dataLineage: { snapshotId: 'old', untimed: true } });
    await markReading(s, 'ipo', 'NSE', 'new', '2026-12-30T13:30:00.000Z');
    expect(written.at(-1)!.dataLineage.untimed).toBeNull();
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

describe('a new reading keeps nothing of an earlier reading (E-final-pass-gaps-30dec)', () => {
  // The repository merges lineage into the stored jsonb, so a key the new mark omits survives.
  const merging = (prior: { source: string; dataLineage: Record<string, unknown> }) => {
    let row = prior;
    const s: MarkStore = {
      findByField: async () => row,
      trackFieldUpdate: async (i) => {
        const next = i as unknown as typeof prior;
        row = { source: next.source, dataLineage: { ...row.dataLineage, ...next.dataLineage } };
      },
    };
    return { s, row: () => row };
  };
  // Conceptia / Transline, 31 Dec 2026 00:03 IST: Chittorgarh confirmed the 18:03 reading; 00:05 NSE wrote a new one.
  const confirmedOld = () => ({
    source: 'CHITTORGARH',
    dataLineage: { method: SUBSCRIPTION_CONFIRMED_METHOD, snapshotId: 'old', agreedWith: 'CHITTORGARH', basis: 'SAME', asOn: '2026-12-30T12:25:00.000Z', url: 'u', readAt: '2026-12-30T12:33:00.000Z' },
  });

  it('a confirmed mark on the new reading claims no agreement Chittorgarh gave the old one', async () => {
    const { s, row } = merging(confirmedOld());
    await markReading(s, 'ipo', 'NSE', 'new', '2026-12-30T13:30:00.000Z');
    await confirmReading(s, 'ipo', 'NSE', 'new');
    const finality = subscriptionFinality(row(), 'new');
    expect(finality).toEqual({ state: 'confirmed', readAt: '2026-12-30T13:30:00.000Z' });
  });

  it('an unconfirmed new reading does not take the old reading time', async () => {
    const { s, row } = merging(confirmedOld());
    await confirmReading(s, 'ipo', 'NSE', 'new');
    expect(subscriptionFinality(row(), 'new')).toEqual({ state: 'confirmed' });
  });

  it('the same reading keeps the agreement it was given', async () => {
    const { s, row } = merging(confirmedOld());
    await confirmReading(s, 'ipo', 'NSE', 'old');
    expect(subscriptionFinality(row(), 'old')).toMatchObject({ state: 'confirmed', readAt: '2026-12-30T12:33:00.000Z' });
    expect(row().dataLineage.basis).toBe('SAME');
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

describe('isUntimedReading (E-final-pass-gaps-30dec)', () => {
  it.each([
    ['this reading, no exchange time', { snapshotId: 's', untimed: true }, true],
    ['another reading', { snapshotId: 'old', untimed: true }, false],
    ['this reading, timed', { snapshotId: 's', untimed: null }, false],
    ['no mark', null, false],
  ])('%s', (_n, dataLineage, expected) => {
    expect(isUntimedReading(dataLineage ? { dataLineage } : null, 's')).toBe(expected);
  });
});
