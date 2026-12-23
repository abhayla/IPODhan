/**
 * Unit Tests: IPO Score Display Adapter (T-489): a current score (0-100) becomes the 0-10
 * display model. No rating word and no reasoning text (OD-280).
 */

import { describe, it, expect } from 'vitest';
import { adaptStoredScore } from '@/lib/adapters/ipo-score-display-adapter';
import type { CurrentScore } from '@/lib/services/ipo-current-score';

function makeStoredScore(overrides: Partial<CurrentScore> = {}): CurrentScore {
  return {
    id: 'score-1',
    ipoId: 'ipo-1',
    totalScore: 85,
    fundamentalScore: 20,
    sentimentScore: 23,
    subscriptionScore: 22,
    issueSizeScore: 20,
    confidence: 'HIGH',
    algorithmVersion: '1.0.0',
    calculatedAt: new Date('2026-09-01T10:00:00Z'),
    createdAt: new Date('2026-09-01T10:00:00Z'),
    updatedAt: new Date('2026-09-01T10:00:00Z'),
    ...overrides,
  };
}

describe('adaptStoredScore', () => {
  it('normalises the 0-100 stored total onto the 0-10 scale', () => {
    const display = adaptStoredScore(makeStoredScore({ totalScore: 85 }));
    expect(display.totalScore).toBe(8.5);
    expect(display.maxScore).toBe(10);
  });

  it('carries the metadata through, with no rating word or reasoning text', () => {
    const row = makeStoredScore({ algorithmVersion: '2.0.0' });
    const display = adaptStoredScore(row);
    expect(display).not.toHaveProperty('reasoning');
    expect(display).not.toHaveProperty('ratingLabel');
    expect(display.algorithmVersion).toBe('2.0.0');
    expect(display.calculatedAt).toEqual(row.calculatedAt);
  });

  // OD-291: the four bars are the four inputs that score, at the points they really carry.
  it('shows the four scored inputs with their real points and no placeholder or confidence', () => {
    const display = adaptStoredScore(
      makeStoredScore({ fundamentalScore: 25, sentimentScore: 25, subscriptionScore: 25, issueSizeScore: 22.5 })
    );
    expect(display.components).toEqual([
      { label: 'Financial Strength', score: 3, maxScore: 3 },
      { label: 'Valuation (P/E)', score: 1, maxScore: 1 },
      { label: 'Subscription Demand', score: 2, maxScore: 2 },
      { label: 'Issue Size', score: 0.45, maxScore: 0.5 },
    ]);
    expect(display).not.toHaveProperty('confidencePercent');
  });
});
