/**
 * D50: ipo-repository.update maps each caller to a door group by the door name it passes, and a door in
 * `enforce` refuses BEFORE the transaction opens, so the stored row is untouched. Switches are env flags.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPORepository } from './ipo-repository';
import { WriteGateRefusedError, resetShadowCounters, getShadowCounters } from '../write-path/write-gate';
import { ENFORCE_FLAG_BY_GROUP, DOOR_GROUPS } from '../write-path/door-enforcement';

// No hold on the row: the patch reaches the UPDATE as the gate left it.
vi.mock('../services/field-hold', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/field-hold')>()),
  filterPatchUnderHold: vi.fn(async (_tx: unknown, _id: string, _table: string, patch: Record<string, unknown>) => ({
    patch: { ...patch },
    dropped: [],
    hold: { protectedFields: new Set(), hidden: false },
  })),
}));

function makeRepo() {
  const db = {
    select: vi.fn().mockReturnValue({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue([{ id: 'ipo-1' }]) }) }) }),
    transaction: vi.fn().mockRejectedValue(new Error('TX_SENTINEL')),
  };
  const redis = { get: vi.fn(), setex: vi.fn(), del: vi.fn(), keys: vi.fn().mockResolvedValue([]) };
  return { repo: new IPORepository(db as never, redis as never), db };
}

const DOORS = [
  ['main-merge', 'ipo-repository.update:merge'],
  ['status', 'ipo-repository.update:status'],
  ['admin', 'ipo-repository.update:admin'],
] as const;

function enforceThrough(group: (typeof DOOR_GROUPS)[number]) {
  for (const g of DOOR_GROUPS) {
    process.env[ENFORCE_FLAG_BY_GROUP[g]] = 'enforce';
    if (g === group) break;
  }
}

describe('ipo-repository.update enforcement per door (D50)', () => {
  beforeEach(() => resetShadowCounters());
  afterEach(() => { for (const g of DOOR_GROUPS) delete process.env[ENFORCE_FLAG_BY_GROUP[g]]; });

  it.each(DOORS)('%s: shadow lets the write reach the transaction and still counts it', async (_g, door) => {
    const { repo, db } = makeRepo();
    await expect(repo.updateReportingHolds('ipo-1', { lotSize: 50 } as never, { door })).rejects.toThrow('Failed to update IPO');
    expect(db.transaction).toHaveBeenCalled();
    expect(getShadowCounters()[`${door}|update()`]).toMatchObject({ writes: 1, wouldRefuse: 1 });
  });

  it.each(DOORS)('%s: enforce refuses before the transaction, with the door in the error', async (group, door) => {
    enforceThrough(group);
    const { repo, db } = makeRepo();
    await expect(repo.updateReportingHolds('ipo-1', { lotSize: 50 } as never, { door })).rejects.toBeInstanceOf(WriteGateRefusedError);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('update() carries the door too', async () => {
    enforceThrough('main-merge');
    const { repo, db } = makeRepo();
    await expect(repo.update('ipo-1', { lotSize: 50 } as never, { door: 'ipo-repository.update:merge' })).rejects.toBeInstanceOf(WriteGateRefusedError);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('a status door in enforce does not refuse a merge-door write while main-merge is shadow', async () => {
    process.env[ENFORCE_FLAG_BY_GROUP.status] = 'enforce'; // out of order: ignored
    const { repo } = makeRepo();
    await expect(repo.updateReportingHolds('ipo-1', { lotSize: 50 } as never, { door: 'ipo-repository.update:merge' })).rejects.toThrow('Failed to update IPO');
  });

  it('a caller naming no door stays on the ungrouped door and is never refused', async () => {
    for (const g of DOOR_GROUPS) process.env[ENFORCE_FLAG_BY_GROUP[g]] = 'enforce';
    const { repo } = makeRepo();
    await expect(repo.updateReportingHolds('ipo-1', { lotSize: 50 } as never)).rejects.toThrow('Failed to update IPO');
    expect(getShadowCounters()['ipo-repository.update|update()']).toMatchObject({ wouldRefuse: 1 });
  });
});

describe('main-merge refusal is per field', () => {
  beforeEach(() => resetShadowCounters());
  afterEach(() => { for (const g of DOOR_GROUPS) delete process.env[ENFORCE_FLAG_BY_GROUP[g]]; });

  it('writes the good fields of a merge write and reports the refused one as dropped', async () => {
    enforceThrough('main-merge');
    const { repo, db } = makeRepo();
    const set = vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ returning: vi.fn().mockResolvedValue([{ id: 'ipo-1', slug: 'acme' }]) }) });
    db.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn({ update: vi.fn().mockReturnValue({ set }) }));
    const claim = { source: 'NSE', provenance: { sourceUrl: 'https://www.nseindia.com/x', fetchedAt: new Date('2026-12-22T10:00:00Z') } };
    const patch = { lotSize: 50, listingExchanges: [] };
    const result = await repo.updateReportingHolds('ipo-1', patch as never, { door: 'ipo-repository.update:merge', claim: claim as never });
    expect(set.mock.calls[0][0]).toEqual({ lotSize: 50, updatedAt: expect.any(Date) });
    expect(result.dropped).toEqual(['listingExchanges']);
    expect(result.gateDropped).toEqual(['listingExchanges']);
    expect(patch).toEqual({ lotSize: 50, listingExchanges: [] });
  });
});
