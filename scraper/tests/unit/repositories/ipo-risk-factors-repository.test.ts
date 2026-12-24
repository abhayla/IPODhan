/**
 * Direct unit tests for IpoRiskFactorsRepository (T-428 WP C-1).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { IpoRiskFactorsRepository } from '@ipodhan/shared/repositories';
import { prepareRiskFactorRows } from '@ipodhan/shared/repositories/ipo-risk-factors-repository';
import { isRiskHeading } from '@ipodhan/shared/utils/risk-factor-heading-key';
import type Redis from 'ioredis';

function makeMockRedis() {
  return {
    get: vi.fn(),
    setex: vi.fn(),
    set: vi.fn(),
    del: vi.fn().mockResolvedValue(1),
    keys: vi.fn().mockResolvedValue([]),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as unknown as Redis;
}

function makeMockTx(insertedRows: unknown[]) {
  const calls: string[] = [];
  return {
    calls,
    tx: {
      // §9.2 item 8: the list-ownership read (lock + hold) finds no IPO row, so the list is not owned.
      execute: vi.fn().mockResolvedValue({ rows: [] }),
      delete: vi.fn().mockReturnValue({
        where: vi.fn(() => {
          calls.push('delete');
          return Promise.resolve([]);
        }),
      }),
      insert: vi.fn().mockReturnValue({
        values: vi.fn().mockReturnValue({
          returning: vi.fn(() => {
            calls.push('insert');
            return Promise.resolve(insertedRows);
          }),
        }),
      }),
    },
  };
}

describe('IpoRiskFactorsRepository', () => {
  let mockRedis: Redis;

  beforeEach(() => {
    vi.clearAllMocks();
    mockRedis = makeMockRedis();
  });

  describe('replaceForIpo', () => {
    const rows = [
      { ipoId: 'ipo-1', seq: 1, heading: 'Customer concentration', body: 'Top 5 customers...', kpis: null },
      { ipoId: 'ipo-1', seq: 2, heading: 'Litigation', body: 'Ongoing cases...', kpis: null },
    ];

    it('deletes existing rows before inserting the new set, in one transaction', async () => {
      const { calls, tx } = makeMockTx(rows.map((r, i) => ({ id: `rf-${i}`, ...r })));
      const mockDb = {
        transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(tx)),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any;

      const repo = new IpoRiskFactorsRepository(mockDb, mockRedis);
      const result = await repo.replaceForIpo('ipo-1', rows);

      expect(calls).toEqual(['delete', 'insert']);
      expect(result).toHaveLength(2);
    });

    it('skips the insert call (but still deletes) when replacing with an empty list', async () => {
      const { calls, tx } = makeMockTx([]);
      const mockDb = {
        transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(tx)),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any;

      const repo = new IpoRiskFactorsRepository(mockDb, mockRedis);
      const result = await repo.replaceForIpo('ipo-1', []);

      expect(calls).toEqual(['delete']);
      expect(result).toEqual([]);
    });

    it('invalidates the per-IPO cache after a successful replace', async () => {
      const { tx } = makeMockTx(rows.map((r, i) => ({ id: `rf-${i}`, ...r })));
      const mockDb = {
        transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(tx)),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any;

      const repo = new IpoRiskFactorsRepository(mockDb, mockRedis);
      await repo.replaceForIpo('ipo-1', rows);

      expect(mockRedis.del).toHaveBeenCalledWith('ipo-risk-factors:ipo:ipo-1');
    });
  });
});

describe('isRiskHeading (text that is not a risk heading is blanked)', () => {
  it.each([
    'Share Capital 1493.94 1493.94 746.97 746.97',
    'Loan given** Amit Sachdeva Chief Financial officer - - 2.56 - -',
    'Short-term employee benefits^ Neha Boob Relative of KMP 2.38 - 5.90 - -',
    '35 September 16, 2026 Ready for FIBE MIND examination',
    'Mr.',
  ])('rejects %s', (heading) => {
    expect(isRiskHeading(heading)).toBe(false);
  });

  it.each([
    'We depend on a few customers.',
    '57.55%, 53.48% and 43.33% of our assets under management are unsecured loans.',
    'Our revenue of ₹1,800.00 million in Fiscal 2026 - 2025 may not recur.',
    'About 27.89% - 42.51% of our revenue came from four states.',
  ])('accepts %s', (heading) => {
    expect(isRiskHeading(heading)).toBe(true);
  });

  it('never writes a table row', () => {
    const prepared = prepareRiskFactorRows([
      { ipoId: 'i', heading: 'Net worth 4123.80 4123.80 3504.09', body: null, kpis: null },
      { ipoId: 'i', heading: 'We depend on a few customers.', body: null, kpis: null },
    ]);
    expect(prepared.rows.map((r) => r.heading)).toEqual(['We depend on a few customers.']);
    expect(prepared.droppedNotHeading).toHaveLength(1);
  });
});
