/**
 * The score filter takes the 0-10 ranges a reader sees; the current score is held as 0-100.
 */
import { describe, it, expect, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import type Redis from 'ioredis';
import { IPORepository } from '@/lib/repositories/ipo-repository';

vi.mock('@/lib/services/ipo-current-score', () => ({
  // Raw 53 is shown to a reader as 5.3/10.
  loadCurrentScores: vi.fn(async () => new Map([['ipo-53', { totalScore: 53 }]])),
}));

async function countQueryParams(scoreRange: string): Promise<unknown[]> {
  const wheres: SQL[] = [];
  const step = (rows: unknown[]) => {
    const chain: Record<string, unknown> = {};
    for (const name of ['from', 'leftJoin', 'orderBy', 'limit', 'offset']) chain[name] = () => chain;
    chain.where = (condition: SQL) => {
      wheres.push(condition);
      return chain;
    };
    chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve(rows).then(resolve);
    return chain;
  };
  // In order: candidate ids, the count, the page of rows.
  const select = vi
    .fn()
    .mockReturnValueOnce(step([{ id: 'ipo-53' }]))
    .mockReturnValueOnce(step([{ count: 0 }]))
    .mockReturnValue(step([]));
  const redis = { get: vi.fn(async () => null), setex: vi.fn(), set: vi.fn() } as unknown as Redis;
  const repository = new IPORepository({ select, execute: vi.fn(async () => ({ rows: [] })) } as never, redis);

  await repository.findAll({ scoreRange, includeHidden: true });

  return new PgDialect().sqlToQuery(wheres[1]).params;
}

describe('findAll scoreRange', () => {
  it('returns an IPO shown as 5.3/10 for the 5 to 7.4 range', async () => {
    expect(await countQueryParams('5-7.4')).toContain('ipo-53');
  });

  it('reads an old 0-100 link as the matching 0-10 range', async () => {
    expect(await countQueryParams('51-75')).toContain('ipo-53');
  });

  it('leaves it out of the 7.5 to 10 range', async () => {
    expect(await countQueryParams('7.5-10')).not.toContain('ipo-53');
  });
});
