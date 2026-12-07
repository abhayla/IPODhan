/**
 * OD-172: a stored ipo_scores row written by an older algorithm (realtime-v1.0 used GMP)
 * is never served; the score is recomputed. A row from the current version is reused.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const calculateScore = vi.fn();
vi.mock('@/lib/services/ipo-scoring-realtime', () => ({
  IPOScoringService: vi.fn().mockImplementation(() => ({ calculateScore })),
}));

import { IPOScoreRealtimeRepository } from '@/lib/repositories/ipo-score-realtime-repository';
import { SCORE_ALGORITHM_VERSION } from '@/lib/services/score-algorithm-version';
import { getRealtimeScoreKey } from '@/lib/cache/cache-keys';

const FRESH_SCORE = {
  financialStrength: 2, valuation: 1, subscriptionDemand: 1.5, marketPerformance: 0,
  fundamentals: 0.5, total: 5, rating: 'Average', confidence: 80, breakdown: {},
};

function storedRow(algorithmVersion: string) {
  return {
    ipoId: 'ipo-1', totalScore: 90, fundamentalScore: 20, sentimentScore: 25, subscriptionScore: 20,
    sectorScore: 25, verdict: 'STRONG_BUY', confidence: 'HIGH', algorithmVersion,
    calculatedAt: new Date(),
  };
}

function makeDb(row: ReturnType<typeof storedRow>) {
  const limits = [[{ status: 'LISTED' }], [row]];
  const chain = {
    select: () => chain, from: () => chain, where: () => chain,
    limit: () => Promise.resolve(limits.shift()),
    insert: () => chain, values: () => chain, onConflictDoUpdate: () => Promise.resolve(),
  };
  return chain;
}

const redis = { get: vi.fn(async () => null), setex: vi.fn(async () => 'OK'), set: vi.fn(async () => 'OK'), del: vi.fn() };

describe('IPOScoreRealtimeRepository algorithm version gate', () => {
  beforeEach(() => {
    calculateScore.mockReset().mockResolvedValue(FRESH_SCORE);
    redis.get.mockClear();
  });

  it('recomputes instead of serving a recent row from the GMP-era algorithm', async () => {
    const repo = new IPOScoreRealtimeRepository(makeDb(storedRow('realtime-v1.0')) as never, redis as never);
    const score = await repo.getOrCalculateScore('ipo-1');
    expect(calculateScore).toHaveBeenCalledWith('ipo-1');
    expect(score.total).toBe(5);
  });

  it('reuses a recent row from the current algorithm', async () => {
    const repo = new IPOScoreRealtimeRepository(makeDb(storedRow(SCORE_ALGORITHM_VERSION)) as never, redis as never);
    const score = await repo.getOrCalculateScore('ipo-1');
    expect(calculateScore).not.toHaveBeenCalled();
    expect(score.total).toBe(9);
  });

  it('reads the cache under a key that carries the algorithm version', async () => {
    const repo = new IPOScoreRealtimeRepository(makeDb(storedRow(SCORE_ALGORITHM_VERSION)) as never, redis as never);
    await repo.getOrCalculateScore('ipo-1');
    expect(redis.get).toHaveBeenCalledWith(getRealtimeScoreKey('ipo-1', SCORE_ALGORITHM_VERSION));
    expect(getRealtimeScoreKey('ipo-1', SCORE_ALGORITHM_VERSION)).not.toBe('ipo:score:realtime:ipo-1');
  });
});
