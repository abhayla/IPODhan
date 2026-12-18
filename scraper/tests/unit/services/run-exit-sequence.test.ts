import { beforeEach, describe, expect, it, vi } from 'vitest';

const order: string[] = [];
const notifyOwner = vi.fn();
vi.mock('../../../src/services/owner-notify.js', () => ({
  notifyOwner: (...a: unknown[]) => notifyOwner(...a),
  flushOwnerNotify: async () => { order.push('flushOwnerNotify'); },
}));

import { shadowGate, resetShadowCounters, getShadowCounters, getWinnerCompareCounters, resetWinnerCompareCounters, winnerCompareFromRow, SEED_RANK_RULES } from '@ipodhan/shared/write-path';
import { finishRun, finishRunOnSignal } from '../../../src/services/run-exit-sequence.js';

const stored = { segment: 'MAINBOARD', listingExchanges: ['NSE'], issueType: 'BOOK_BUILDING', lotSize: 100, faceValue: 10 };
const slowLoader = { load: () => new Promise<typeof SEED_RANK_RULES>((r) => setTimeout(() => r(SEED_RANK_RULES), 50)) };
const brokenLoader = { load: async () => { throw new Error('table missing'); } };
const never = { load: () => new Promise<never>(() => {}) };

describe('signal exit runs the real shadow finish (E-W7-followup)', () => {
  beforeEach(() => { resetWinnerCompareCounters(); resetShadowCounters(); notifyOwner.mockReset(); order.length = 0; });

  it('waits for a compare still in flight, then clears the counters (flushed)', async () => {
    shadowGate({ door: 't.door', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: { ...winnerCompareFromRow(stored), rankRules: slowLoader } });
    expect(getShadowCounters()['t.door|NSE'].writes).toBe(1);
    await finishRunOnSignal();
    expect(getShadowCounters()).toEqual({});
    expect(getWinnerCompareCounters()).toEqual({});
    expect(order).toEqual(['flushOwnerNotify', 'flushOwnerNotify']);
    expect(notifyOwner).not.toHaveBeenCalled();
  });

  it('alerts the owner when a compare was skipped, on the signal path too', async () => {
    shadowGate({ door: 't.door', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: { ...winnerCompareFromRow(stored), rankRules: brokenLoader } });
    await finishRunOnSignal();
    expect(notifyOwner).toHaveBeenCalledWith('P2', expect.stringContaining('rank table unavailable'), expect.anything());
  });

  it('is bounded: a hung compare cannot hold the exit', async () => {
    shadowGate({ door: 't.door', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: { ...winnerCompareFromRow(stored), rankRules: never } });
    const t0 = Date.now();
    await finishRunOnSignal(300);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('finishRun never throws', async () => {
    await expect(finishRun()).resolves.toBeUndefined();
  });
});
