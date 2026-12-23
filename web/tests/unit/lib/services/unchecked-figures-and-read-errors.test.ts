import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/db/index', async (original) => ({ ...(await original<object>()), db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: () => ({}) }));
vi.mock('@ipodhan/shared/repositories/return-proofs', () => ({ loadReturnProofs: () => Promise.resolve([]) }));
// The figure record is read and holds no final document: these cases are about the sanity check, not the gate.
vi.mock('@ipodhan/shared/repositories/final-figure-evidence', () => {
  const none = () => ({ documentTypes: [], receipts: [], adminHeld: new Set() });
  return {
    loadFigureEvidence: async () => none(),
    loadFigureEvidenceFor: async (_db: unknown, ids: string[]) => new Map(ids.map((id) => [id, none()])),
  };
});
vi.mock('@ipodhan/shared/repositories/financial-statements-repository', () => ({
  FinancialStatementsRepository: class {
    listByIpo = () => Promise.reject(new Error('query failed', { cause: new Error('relation missing') }));
  },
}));

import { logger } from '@/lib/logger';
import { statementsOf } from '@/lib/services/financial-statements-read';
import { IPOScoringService } from '@/lib/services/ipo-scoring-realtime';

describe('statementsOf', () => {
  it('returns no rows and says why when they cannot be read', async () => {
    await expect(statementsOf('ipo-1')).resolves.toEqual([]);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ ipoId: 'ipo-1', error: 'query failed', cause: 'relation missing' }),
      expect.any(String)
    );
  });
});

describe('realtime score', () => {
  /** The service reads, in order: ipos, financial_data, ipo_financials, subscriptions, listing. */
  function scoreWith(financialRoe: string | null, enhancedRoe: string | null, proven = true) {
    const results = [
      [{ id: 'ipo-1', issueSize: null, status: 'LISTED', listingDate: '2025-01-06' }],
      [{ ipoId: 'ipo-1', roe: financialRoe, kpiPeriods: proven && financialRoe ? { roe: { fy: 2025, v: Number(financialRoe) } } : null }],
      enhancedRoe === null ? [] : [{ ipoId: 'ipo-1', roePercentage: enhancedRoe }],
      [],
      [],
    ];
    const chain = () => {
      const rows = results.shift() ?? [];
      const step: Record<string, unknown> = {};
      for (const name of ['from', 'where', 'orderBy']) step[name] = () => step;
      step.then = (resolve: (v: unknown) => unknown) => Promise.resolve(rows).then(resolve);
      return step;
    };
    return new IPOScoringService({ select: chain, selectDistinctOn: chain } as never).calculateScore('ipo-1');
  }

  it.each([
    ['financial_data', '450', null],
    ['ipo_financials', null, '450'],
  ])('ignores an impossible ROE from %s', async (_table, financialRoe, enhancedRoe) => {
    const score = await scoreWith(financialRoe, enhancedRoe);

    expect(score.breakdown.roe).toBeUndefined();
    expect(score.financialStrength).toBe(0);
  });

  it('still counts a plausible ROE', async () => {
    const score = await scoreWith('25', null);

    expect(score.breakdown.roe).toBe(25);
    expect(score.financialStrength).toBe(1);
  });

  it('does not score a ROE with no proven fiscal year', async () => {
    const score = await scoreWith('25', null, false);

    expect(score.breakdown.roe).toBeUndefined();
  });
});
