/**
 * findHistorical must filter gain/loss and order blanks in SQL, before the page is cut.
 * (The row-level proof on real Postgres is tests/integration/history-filters.integration.test.ts.)
 */
import { describe, it, expect, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { IPORepository } from '@/lib/repositories/ipo-repository';

const render = (clause: unknown) => new PgDialect().sqlToQuery(clause as SQL).sql;

async function run(filters: Parameters<IPORepository['findHistorical']>[0]) {
  const count = { from: vi.fn().mockReturnThis(), leftJoin: vi.fn().mockReturnThis(), where: vi.fn().mockResolvedValue([{ count: 0 }]) };
  const rows = {
    from: vi.fn().mockReturnThis(), leftJoin: vi.fn().mockReturnThis(), where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), offset: vi.fn().mockResolvedValue([]),
  };
  const db = { select: vi.fn().mockReturnValueOnce(count).mockReturnValueOnce(rows), execute: vi.fn().mockResolvedValue({ rows: [] }) };
  const redis = { get: vi.fn().mockResolvedValue(null), setex: vi.fn(), set: vi.fn() };
  await new IPORepository(db as never, redis as never).findHistorical(filters);
  return { countWhere: render(count.where.mock.calls[0][0]), orderBy: render(rows.orderBy.mock.calls[0][0]) };
}

describe('findHistorical SQL', () => {
  it.each([['Positive', '>'], ['Negative', '<']] as const)('%s is in the WHERE that the total counts', async (performance, op) => {
    const { countWhere } = await run({ performance });
    // The served gain: stored gain only on a row with an exchange opening price.
    expect(countWhere).toMatch(new RegExp(`listing_open_price" > 0 THEN "listing_performance"."listing_gain_percent" END\\) ${op}`));
  });

  it('listing gain descending puts blank gains last', async () => {
    const { orderBy } = await run({ sort: 'listing_gain', sortOrder: 'desc' });
    expect(orderBy.toLowerCase()).toContain('desc nulls last');
  });
});
