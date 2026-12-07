/**
 * OD-172: with GMP gone the star rating normalizes over the factors that have data. A
 * missing financial record or an empty subscription list must carry no weight, not be
 * averaged in as a 0 (it used to: `dataPoints > 0` was always true, `[]` is truthy).
 */
import { describe, it, expect } from 'vitest';
import { calculateIPORating, calculateMarketScore } from '@/lib/utils/rating-calculator';
import type { IPO } from '@/lib/db/types';

const ipo = {
  issueSize: 3_000_000_000, segment: 'MAINBOARD', sector: 'Technology',
  priceRangeMin: 100, priceRangeMax: 110, lotSize: 130, status: 'UPCOMING',
} as unknown as IPO;

describe('calculateIPORating with missing factors', () => {
  it('rates on market and fundamentals alone when there are no financials or subscriptions', () => {
    const none = calculateIPORating(ipo, null, null);
    const emptyList = calculateIPORating(ipo, null, []);
    // An empty subscription list is the same as no subscriptions.
    expect(emptyList.score).toBe(none.score);
    // The score sits between the two present factors, never pulled toward 0 by absent ones.
    const market = calculateMarketScore(ipo);
    expect(none.score).toBeGreaterThanOrEqual(Math.min(market, none.factors.fundamentalScore) - 1);
    expect(none.score).toBeLessThanOrEqual(Math.max(market, none.factors.fundamentalScore) + 1);
    expect(none.rating).toBeGreaterThanOrEqual(1);
    expect(none.rating).toBeLessThanOrEqual(5);
    expect(Number.isFinite(none.score)).toBe(true);
  });

  it('reports confidence from the factors actually present', () => {
    expect(calculateIPORating(ipo, null, []).confidence).toBe(50);
  });
});
