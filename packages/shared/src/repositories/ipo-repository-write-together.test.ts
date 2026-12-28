/**
 * W1-12 (B13): a price and its as-of time are one reading. An admin hold on either column must
 * keep both, inside the write transaction. The Postgres cases are in
 * scraper/tests/integration/post-listing-price.integration.test.ts.
 */
import { describe, it, expect, vi } from 'vitest';
import { IPORepository } from './ipo-repository';

const TOGETHER = ['currentPrice', 'currentPriceUpdatedAt'] as const;
const PATCH = { currentPrice: '132.88', currentPriceUpdatedAt: new Date('2026-09-24T06:47:31Z') };

async function write(held: string[]) {
  const sets: Array<Record<string, unknown>> = [];
  const row = { id: 'i', slug: 's' };
  const tx = {
    execute: vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: 'i', scraper_locked: false, hidden_at: null }] })
      .mockResolvedValueOnce({ rows: held.map((field_name) => ({ ipo_id: 'i', field_name })) }),
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [row] }) }) }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        sets.push(values);
        return { where: () => ({ returning: async () => [row] }) };
      },
    }),
  };
  const db = { transaction: async (fn: (t: unknown) => unknown) => fn(tx) };
  const redis = { get: vi.fn(), setex: vi.fn(), del: vi.fn(), keys: vi.fn().mockResolvedValue([]), scan: vi.fn().mockResolvedValue(['0', []]) };
  const repo = new IPORepository(db as never, redis as never);
  const { dropped } = await repo.updateReportingHolds('i', { ...PATCH } as never, { writeTogether: TOGETHER, skipWinnerCompare: true });
  return { dropped: [...dropped].sort(), sets };
}

describe('updateReportingHolds writeTogether', () => {
  it.each(TOGETHER)('a hold on %s keeps both columns: nothing is SET', async (held) => {
    const { dropped, sets } = await write([held]);
    expect(dropped).toEqual([...TOGETHER]);
    expect(sets).toEqual([]);
  });

  it('with no hold both columns are SET', async () => {
    const { dropped, sets } = await write([]);
    expect(dropped).toEqual([]);
    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatchObject(PATCH);
  });
});
