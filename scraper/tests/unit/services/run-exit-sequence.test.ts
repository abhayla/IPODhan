import { beforeEach, describe, expect, it, vi } from 'vitest';

const order: string[] = [];
const notifyOwner = vi.fn();
vi.mock('../../../src/services/owner-notify.js', () => ({
  notifyOwner: (...a: unknown[]) => notifyOwner(...a),
  flushOwnerNotify: async () => { order.push('flushOwnerNotify'); },
}));

import { shadowGate, resetShadowCounters, getShadowCounters, getWinnerCompareCounters, resetWinnerCompareCounters, winnerCompareFromRow, SEED_RANK_RULES } from '@ipodhan/shared/write-path';
import { EventEmitter } from 'node:events';
import { finishRun, finishRunOnSignal, installFallbackSignalFlush } from '../../../src/services/run-exit-sequence.js';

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

  it('B1: the fallback flush runs first but leaves the counters for the job handler, so the alert is not lost', async () => {
    const proc = Object.assign(new EventEmitter(), { kill: vi.fn(), pid: 1 });
    installFallbackSignalFlush(proc as never);
    let jobDone: Promise<void> = Promise.resolve();
    proc.once('SIGTERM', () => { jobDone = finishRunOnSignal(); });
    shadowGate({ door: 't.door', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: { ...winnerCompareFromRow(stored), rankRules: brokenLoader } });
    await new Promise((r) => setTimeout(r, 10));
    proc.emit('SIGTERM');
    await jobDone;
    expect(notifyOwner).toHaveBeenCalledWith('P2', expect.stringContaining('rank table unavailable'), expect.anything());
    expect(proc.kill).not.toHaveBeenCalled();
  });

  it('with no job handler the fallback flushes and hands the signal back', () => {
    const proc = Object.assign(new EventEmitter(), { kill: vi.fn(), pid: 7 });
    installFallbackSignalFlush(proc as never);
    shadowGate({ door: 't.door', source: 'NSE', fields: { lotSize: 50 } });
    proc.emit('SIGINT');
    expect(getShadowCounters()).toEqual({});
    expect(proc.kill).toHaveBeenCalledWith(7, 'SIGINT');
  });
});
