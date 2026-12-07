/**
 * OD-172: an ipo_scores row written by a GMP-era algorithm (realtime-v1.0, seeded 1.0.0)
 * must never reach a reader — not from the DB join, not from the realtime score API,
 * and not from a value cached in Redis before the version filter shipped.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import type Redis from 'ioredis';
import {
  SCORE_ALGORITHM_VERSION,
  isCurrentScoreVersion,
  withCurrentScoresOnly,
} from '@/lib/services/score-algorithm-version';
import { IPOScoreRealtimeRepository } from '@/lib/repositories/ipo-score-realtime-repository';
import { IPORepository } from '@/lib/repositories/ipo-repository';

const v1Row = {
  ipoId: 'ipo-1',
  totalScore: 90,
  fundamentalScore: 20,
  sentimentScore: 25,
  subscriptionScore: 20,
  sectorScore: 25,
  verdict: 'STRONG_BUY',
  confidence: 'HIGH',
  algorithmVersion: 'realtime-v1.0',
  calculatedAt: new Date(),
};

describe('score algorithm version', () => {
  it('only realtime-v2.0 is current', () => {
    expect(SCORE_ALGORITHM_VERSION).toBe('realtime-v2.0');
    expect(isCurrentScoreVersion('realtime-v2.0')).toBe(true);
    expect(isCurrentScoreVersion('realtime-v1.0')).toBe(false);
    expect(isCurrentScoreVersion('1.0.0')).toBe(false);
    expect(isCurrentScoreVersion(null)).toBe(false);
    expect(isCurrentScoreVersion(undefined)).toBe(false);
  });

  it('withCurrentScoresOnly nulls a cached v1.0 ipoScore at any depth and keeps v2.0', () => {
    const cached = {
      data: [
        { slug: 'a', ipoScore: { ...v1Row } },
        { slug: 'b', ipoScore: { ...v1Row, algorithmVersion: 'realtime-v2.0' } },
        { slug: 'c', ipoScore: null },
      ],
      ipo: { slug: 'd', ipoScore: { ...v1Row, algorithmVersion: '1.0.0' } },
    };
    const out = withCurrentScoresOnly(cached);
    expect(out.data[0].ipoScore).toBeNull();
    expect(out.data[1].ipoScore?.algorithmVersion).toBe('realtime-v2.0');
    expect(out.data[2].ipoScore).toBeNull();
    expect(out.ipo.ipoScore).toBeNull();
    expect(cached.data[0].ipoScore).not.toBeNull();
  });
});

describe('IPOScoreRealtimeRepository', () => {
  const redis = { get: vi.fn(), setex: vi.fn() } as unknown as Redis;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let db: any;
  let insertValues: ReturnType<typeof vi.fn>;
  let conflictSet: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    (redis.get as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    (redis.setex as ReturnType<typeof vi.fn>).mockResolvedValue('OK');
    const selectChain = (rows: unknown[]) => ({
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue(rows),
    });
    conflictSet = vi.fn().mockResolvedValue(undefined);
    insertValues = vi.fn().mockReturnValue({
      onConflictDoUpdate: (arg: { set: unknown }) => conflictSet(arg.set),
    });
    db = {
      select: vi
        .fn()
        .mockReturnValueOnce(selectChain([{ status: 'OPEN' }]))
        .mockReturnValueOnce(selectChain([v1Row])),
      insert: vi.fn().mockReturnValue({ values: insertValues }),
    };
  });

  it('does not serve a recent realtime-v1.0 row; recomputes and stores realtime-v2.0', async () => {
    const repo = new IPOScoreRealtimeRepository(db, redis);
    const fresh = {
      financialStrength: 1,
      valuation: 1,
      subscriptionDemand: 1,
      marketPerformance: 1,
      fundamentals: 0.5,
      total: 4.5,
      rating: 'NEUTRAL',
      confidence: 50,
      breakdown: {},
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const calc = vi.spyOn((repo as any).scoringService, 'calculateScore').mockResolvedValue(fresh);

    const result = await repo.getOrCalculateScore('ipo-1');

    expect(calc).toHaveBeenCalledWith('ipo-1');
    expect(result).toEqual(fresh);
    expect(result.total).not.toBe(9); // the v1.0 row's 90/100 would have read as 9.0
    expect(insertValues.mock.calls[0][0].algorithmVersion).toBe('realtime-v2.0');
    expect(conflictSet.mock.calls[0][0].algorithmVersion).toBe('realtime-v2.0');
  });
});

describe('IPORepository score joins', () => {
  const dialect = new PgDialect();
  const render = (cond: SQL) => dialect.sqlToQuery(cond);

  it('findAll joins only current-version ipo_scores rows', async () => {
    const redis = { get: vi.fn().mockResolvedValue(null), setex: vi.fn() } as unknown as Redis;
    const leftJoin = vi.fn().mockReturnThis();
    const dataSelect = {
      from: vi.fn().mockReturnThis(),
      leftJoin,
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      offset: vi.fn().mockResolvedValue([]),
    };
    const countSelect = { from: vi.fn().mockReturnThis(), where: vi.fn().mockResolvedValue([{ count: 0 }]) };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db: any = {
      select: vi.fn().mockReturnValueOnce(countSelect).mockReturnValueOnce(dataSelect),
      execute: vi.fn().mockResolvedValue({ rows: [] }),
    };
    await new IPORepository(db, redis).findAll({ page: 1, limit: 10 });

    expect(leftJoin).toHaveBeenCalledTimes(1);
    const q = render(leftJoin.mock.calls[0][1]);
    expect(q.sql).toContain('"algorithm_version"');
    expect(q.params).toContain(SCORE_ALGORITHM_VERSION);
  });

  it('a cached findBySlug value holding a v1.0 ipoScore is served with ipoScore null', async () => {
    const cachedDetail = { id: 'ipo-1', slug: 'x', ipoScore: { ...v1Row, calculatedAt: '2026-11-01T00:00:00Z' } };
    const redis = {
      get: vi.fn().mockResolvedValue(JSON.stringify(cachedDetail)),
      setex: vi.fn(),
    } as unknown as Redis;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db: any = { select: vi.fn() };
    const result = await new IPORepository(db, redis).findBySlug('x');
    expect(result?.ipoScore).toBeNull();
    expect(db.select).not.toHaveBeenCalled();
  });
});
