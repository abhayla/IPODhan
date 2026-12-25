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

describe('isRiskHeading on row shapes read from live pages', () => {
  it.each([
    '3,500 Anushree Amol Prabhu',
    'AOC-4 30-10-2019 30-11-2019 Delayed',
    'Pipit NC November 1, 2017 December 31, 2027',
    'Gujarat 490.83 5.27% 204.99 3.49%',
    'Umesh Sharma 23,84,721 Nil',
    'Trade payables a.',
    '(400) Kirit Govindlal Shah 2015 Utpal Shah',
    'April 29, 2013 500 Heta Kalpesh Shah',
    'Some events may have material impact quantitatively;',
    'Secretarial audit report FY 2014-15 to 2019-20 and MR-3',
  ])('rejects %s', (heading) => {
    expect(isRiskHeading(heading)).toBe(false);
  });

  it.each([
    'We have had negative cash flows in the past and may have them in the future The following table sets out our cash flows derived from the Restated Summary Statements for the periods and years indicated in lakhs Particulars Fiscal Fiscal Net cash from operating activities 12.50 14.20',
    'Absence of order book.',
    '15 Directors of our Group Companies have resigned.',
    'Our project cost may rise between ₹ 1,200.50 - 1,300.00 million.',
    '82.33% of our disbursements for years ended March 31, 2026 March 31, 2025 are student loans in one country.',
    'Our Promoters, certain of our Directors, Key Managerial Personnel and Senior Management',
    'We are subject to stringent testing requirements which could expose us to product liability claims by our customers wh…',
  ])('accepts %s', (heading) => {
    expect(isRiskHeading(heading)).toBe(true);
  });
});

describe('listByIpo on rows stored before the fix', () => {
  it('drops only the wrong entries and numbers the kept ones 1..n', async () => {
    const stored = ['We depend on a few customers.', 'Net worth 4123.80 4123.80', 'We lease our premises.'].map(
      (heading, i) => ({ id: `r${i}`, ipoId: 'ipo-1', seq: i + 1, heading, body: null })
    );
    const db = { select: () => ({ from: () => ({ where: () => ({ orderBy: async () => stored }) }) }) };
    const redis = { get: vi.fn(async () => null), set: vi.fn(), setex: vi.fn(), del: vi.fn() };
    const rows = await new IpoRiskFactorsRepository(db as never, redis as never).listByIpo('ipo-1');
    expect(rows.map((r) => [r.seq, r.heading])).toEqual([
      [1, 'We depend on a few customers.'],
      [2, 'We lease our premises.'],
    ]);
  });
});
