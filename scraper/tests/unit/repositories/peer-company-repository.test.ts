/**
 * Item 1 slice s2 fix round (F-1 / GitHub #443): direct unit tests for
 * `PeerCompanyRepository.replaceForIpo` — the de-dupe and the
 * one-transaction shape, without a real database.
 *
 * `scraper/tests/integration/peer-company-replace-atomicity.integration.test.ts`
 * proves the REAL-DB half of F-1 (a genuinely failing insert leaves the
 * previously stored rows intact); this file proves the two things a mock
 * can prove cheaply and deterministically: (1) two rows that normalise to
 * the same key collapse to ONE row before the insert is even attempted, and
 * (2) the delete and the insert both run inside the SAME `db.transaction`
 * callback, never as two independent statements.
 */
import { describe, it, expect, vi } from 'vitest';
import { PeerCompanyRepository, type PeerCompanyInsert } from '../../../src/repositories/peer-company-repository.js';

function makeMockTx(insertedRows: unknown[]) {
  const calls: string[] = [];
  let insertedValues: unknown[] = [];
  return {
    calls,
    getInsertedValues: () => insertedValues,
    tx: {
      // §9.2 item 19: the replace locks the ipos row and reads per-row holds (none held here).
      execute: vi.fn(async (q: { queryChunks: unknown[] }) =>
        /FOR NO KEY UPDATE/.test(JSON.stringify(q.queryChunks)) ? { rows: [{ id: 'ipo-1', scraper_locked: false }] } : { rows: [] }),
      // The stored rows are read AFTER the lock in every branch (no stored rows here).
      select: vi.fn(() => ({ from: vi.fn(() => ({ where: vi.fn(() => Promise.resolve([])) })) })),
      delete: vi.fn().mockReturnValue({
        where: vi.fn(() => {
          calls.push('delete');
          return Promise.resolve([]);
        }),
      }),
      insert: vi.fn().mockReturnValue({
        values: vi.fn((rows: unknown[]) => {
          calls.push('insert');
          insertedValues = rows;
          return {
            returning: vi.fn(() => Promise.resolve(insertedRows)),
          };
        }),
      }),
    },
  };
}

function makeRow(overrides: Partial<PeerCompanyInsert>): PeerCompanyInsert {
  return {
    ipoId: 'ipo-1',
    companyName: 'ABC Ltd',
    normalizedName: 'abc',
    isListed: true,
    ...overrides,
  } as PeerCompanyInsert;
}

describe('PeerCompanyRepository.replaceForIpo (F-1 / GitHub #443)', () => {
  it('de-dupes two rows that normalise to the same key — the LAST occurrence wins, ONE row is written', async () => {
    const { calls, tx, getInsertedValues } = makeMockTx([{ id: 'p-1' }]);
    const mockDb = { transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(tx)) } as never;
    const repo = new PeerCompanyRepository(mockDb);

    const rows = [
      makeRow({ companyName: 'ABC Ltd', normalizedName: 'abc', peRatio: '10.00' }),
      makeRow({ companyName: 'ABC Limited', normalizedName: 'abc', peRatio: '99.00' }),
    ];

    await expect(repo.replaceForIpo('ipo-1', rows)).resolves.toEqual([{ id: 'p-1' }]);

    const written = getInsertedValues() as PeerCompanyInsert[];
    expect(written).toHaveLength(1);
    expect(written[0].companyName).toBe('ABC Limited');
    expect(written[0].peRatio).toBe('99.00');
    // OD-156 round 2: the whole-list path deletes only STORED non-document rows; none are stored here.
    expect(calls).toEqual(['insert']);
  });

  it('two rows with genuinely different keys both survive the de-dupe', async () => {
    const { tx, getInsertedValues } = makeMockTx([{ id: 'p-1' }, { id: 'p-2' }]);
    const mockDb = { transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(tx)) } as never;
    const repo = new PeerCompanyRepository(mockDb);

    const rows = [
      makeRow({ companyName: 'ABC Ltd', normalizedName: 'abc' }),
      makeRow({ companyName: 'XYZ Ltd', normalizedName: 'xyz' }),
    ];

    await repo.replaceForIpo('ipo-1', rows);

    expect(getInsertedValues()).toHaveLength(2);
  });

  it('runs delete and insert inside ONE db.transaction call, never as two independent statements', async () => {
    const { tx } = makeMockTx([]);
    const transactionSpy = vi.fn((cb: (tx: unknown) => unknown) => cb(tx));
    const mockDb = { transaction: transactionSpy } as never;
    const repo = new PeerCompanyRepository(mockDb);

    await repo.replaceForIpo('ipo-1', [makeRow({})]);

    expect(transactionSpy).toHaveBeenCalledTimes(1);
  });

  it('an empty row set is a no-op — no delete, no transaction, existing rows survive (F-3, Tier A follow-up)', async () => {
    const { calls, tx } = makeMockTx([]);
    const transactionSpy = vi.fn((cb: (tx: unknown) => unknown) => cb(tx));
    const mockDb = { transaction: transactionSpy } as never;
    const repo = new PeerCompanyRepository(mockDb);

    const result = await repo.replaceForIpo('ipo-1', []);

    expect(result).toEqual([]);
    expect(calls).toEqual([]);
    expect(transactionSpy).not.toHaveBeenCalled();
  });
});

describe('PeerCompanyRepository drops the web peer-list cache after a write (row A33)', () => {
  it('replaceForIpo deletes peers:<ipoId> once the transaction has committed', async () => {
    const { tx } = makeMockTx([{ id: 'p-1' }]);
    const order: string[] = [];
    const mockDb = {
      transaction: vi.fn(async (cb: (tx: unknown) => unknown) => {
        const out = await cb(tx);
        order.push('commit');
        return out;
      }),
    } as never;
    const redis = { del: vi.fn(async (...keys: string[]) => { order.push(`del:${keys.join(',')}`); }) };
    const repo = new PeerCompanyRepository(mockDb, redis);

    await repo.replaceForIpo('ipo-1', [makeRow({})]);

    expect(order).toEqual(['commit', 'del:peers:ipo-1']);
  });

  it('a Redis failure does not fail the write that already committed', async () => {
    const { tx } = makeMockTx([{ id: 'p-1' }]);
    const mockDb = { transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(tx)) } as never;
    const redis = { del: vi.fn(async () => { throw new Error('redis down'); }) };
    const repo = new PeerCompanyRepository(mockDb, redis);

    await expect(repo.replaceForIpo('ipo-1', [makeRow({})])).resolves.toEqual([{ id: 'p-1' }]);
  });

  it('deleteByIPOId and batchCreate drop the same key', async () => {
    const redis = { del: vi.fn(async () => undefined) };
    const chain = { where: vi.fn(async () => ({ rowCount: 2 })) };
    const mockDb = {
      delete: vi.fn(() => chain),
      insert: vi.fn(() => ({ values: vi.fn(() => ({ returning: vi.fn(async () => [{ id: 'p-1' }]) })) })),
    } as never;
    const repo = new PeerCompanyRepository(mockDb, redis);

    await repo.deleteByIPOId('ipo-2');
    await repo.batchCreate([makeRow({ ipoId: 'ipo-3' })]);

    expect(redis.del).toHaveBeenNthCalledWith(1, 'peers:ipo-2');
    expect(redis.del).toHaveBeenNthCalledWith(2, 'peers:ipo-3');
  });
});
