import { describe, it, expect, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { ReservationRepository } from '../../../src/repositories/reservation-repository';

function harness() {
  const where = vi.fn(async (_condition: SQL) => undefined);
  const tx = { delete: vi.fn(() => ({ where })), insert: vi.fn(() => ({ values: vi.fn(async () => undefined) })) };
  const repo = new ReservationRepository({ transaction: async (run: (t: unknown) => Promise<void>) => run(tx) });
  return { repo, tx, params: () => new PgDialect().sqlToQuery(where.mock.calls[0][0]).params };
}

describe('ReservationRepository.replaceForIpo with keepOthers (OD-391)', () => {
  it('deletes only the categories it writes', async () => {
    const { repo, params } = harness();
    await repo.replaceForIpo('ipo', [{ category: 'MARKET_MAKER', shares: 1 }], { keepOthers: true });
    expect(params()).toEqual(['ipo', 'MARKET_MAKER']);
  });

  it('deletes nothing when it writes nothing', async () => {
    const { repo, tx } = harness();
    await repo.replaceForIpo('ipo', [], { keepOthers: true });
    expect(tx.delete).not.toHaveBeenCalled();
  });

  it('replaces the whole set otherwise', async () => {
    const { repo, params } = harness();
    await repo.replaceForIpo('ipo', [{ category: 'QIB', shares: 1 }]);
    expect(params()).toEqual(['ipo']);
  });
});
