/**
 * W6c: the update door compares the winner engine with the stored row exactly once per write, and not at all
 * for a write that `upsertIPO` already compared at its own door (skipWinnerCompare).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPORepository } from './ipo-repository';
import { getWinnerCompareCounters, resetWinnerCompareCounters } from '../write-path/shadow-winner-compare';

const stored = { id: 'ipo-1', segment: 'MAINBOARD', listingExchanges: ['NSE'], issueType: 'BOOK_BUILDING', lotSize: 100 };

function makeRepo(selectImpl: () => Promise<unknown[]>, extra: Record<string, unknown> = {}) {
  const limit = vi.fn(selectImpl);
  const db = {
    select: vi.fn().mockReturnValue({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit }) }) }),
    transaction: vi.fn().mockRejectedValue(new Error('TX_SENTINEL')),
    ...extra,
  };
  const redis = { get: vi.fn(), setex: vi.fn(), del: vi.fn(), keys: vi.fn().mockResolvedValue([]) };
  return { repo: new IPORepository(db as never, redis as never), db };
}

const settle = () => new Promise((r) => setImmediate(r));

describe('ipo-repository.update winner shadow compare (W6c)', () => {
  beforeEach(() => resetWinnerCompareCounters());

  it('counts one compare per direct write', async () => {
    const { repo } = makeRepo(async () => [stored]);
    await repo.updateReportingHolds('ipo-1', { lotSize: 50 } as never).catch(() => undefined);
    await settle();
    expect(getWinnerCompareCounters()['ipo-repository.update|update()'].compares).toBe(1);
  });

  it('counts nothing and reads nothing when upsertIPO already compared the write', async () => {
    const { repo, db } = makeRepo(async () => [stored]);
    await repo.updateReportingHolds('ipo-1', { lotSize: 50 } as never, { skipWinnerCompare: true }).catch(() => undefined);
    await settle();
    expect(getWinnerCompareCounters()['ipo-repository.update|update()']).toBeUndefined();
    expect(db.select).not.toHaveBeenCalled();
  });

  it('a failed stored-row read does not stop the write path', async () => {
    const { repo, db } = makeRepo(async () => { throw new Error('boom'); });
    await expect(repo.updateReportingHolds('ipo-1', { lotSize: 50 } as never)).rejects.toThrow();
    expect(db.transaction).toHaveBeenCalled();
  });

  it('W6e: a transaction-bound repository does not read, and counts a TXN_BOUND skip', async () => {
    const { repo, db } = makeRepo(async () => [stored], { rollback: vi.fn() });
    await repo.updateReportingHolds('ipo-1', { lotSize: 50 } as never).catch(() => undefined);
    await settle();
    expect(db.select).not.toHaveBeenCalled();
    const c = getWinnerCompareCounters()['ipo-repository.update|update()'];
    expect(c.compares).toBe(1);
    expect(c.skipped).toEqual({ TXN_BOUND: 1 });
  });

  it('W6e: skipWinnerCompare wins over a transaction-bound repository (no count at all)', async () => {
    const { repo } = makeRepo(async () => [stored], { rollback: vi.fn() });
    await repo.updateReportingHolds('ipo-1', { lotSize: 50 } as never, { skipWinnerCompare: true }).catch(() => undefined);
    await settle();
    expect(getWinnerCompareCounters()['ipo-repository.update|update()']).toBeUndefined();
  });

  it('W3: an empty stored-row read is counted as a NO_STORED skip', async () => {
    const { repo } = makeRepo(async () => []);
    await repo.updateReportingHolds('ipo-1', { lotSize: 50 } as never).catch(() => undefined);
    await settle();
    const c = getWinnerCompareCounters()['ipo-repository.update|update()'];
    expect(c.compares).toBe(1);
    expect(c.skipped).toEqual({ NO_STORED: 1 });
  });

  it('W6e: a failed stored-row read is counted as a READ_FAILED skip', async () => {
    const { repo } = makeRepo(async () => { throw new Error('boom'); });
    await repo.updateReportingHolds('ipo-1', { lotSize: 50 } as never).catch(() => undefined);
    await settle();
    expect(getWinnerCompareCounters()['ipo-repository.update|update()'].skipped).toEqual({ READ_FAILED: 1 });
  });
});
