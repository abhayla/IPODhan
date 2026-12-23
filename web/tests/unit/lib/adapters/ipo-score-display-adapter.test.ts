/**
 * Unit Tests: IPO Score Display Adapter (T-489): a current score (0-100) becomes the 0-10
 * display model. No rating word and no reasoning text (OD-280).
 */

import { describe, it, expect } from 'vitest';
import { adaptStoredScore } from '@/lib/adapters/ipo-score-display-adapter';
import type { IPOScore } from '@/lib/db/types';

function makeStoredScore(overrides: Partial<IPOScore> = {}): IPOScore {
  return {
    id: 'score-1',
    ipoId: 'ipo-1',
    totalScore: 85,
    fundamentalScore: 20,
    sentimentScore: 23,
    subscriptionScore: 22,
    sectorScore: 21,
    verdict: 'APPLY',
    confidence: 'HIGH',
    reasoning: 'Strong fundamentals and positive market sentiment',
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

  it.each([
    ['HIGH', 85],
    ['MEDIUM', 65],
    ['LOW', 40],
  ] as const)('maps confidence %s to %i%%', (confidence, expected) => {
    const display = adaptStoredScore(makeStoredScore({ confidence }));
    expect(display.confidencePercent).toBe(expected);
  });

  it('produces four real components scaled from the 0-25 component columns', () => {
    const display = adaptStoredScore(
      makeStoredScore({ fundamentalScore: 25, sentimentScore: 25, subscriptionScore: 25, sectorScore: 25 })
    );
    expect(display.components.slice(0, 4)).toEqual([
      { label: 'Financial Strength', score: 3, maxScore: 3 },
      { label: 'Valuation', score: 2, maxScore: 2 },
      { label: 'Subscription Demand', score: 2, maxScore: 2 },
      { label: 'Market Performance', score: 2, maxScore: 2 },
    ]);
  });

  it('does NOT double-count fundamentalScore into a fabricated Fundamentals bar — uses the honest placeholder instead', () => {
    // Regression (round 2): fundamentalScore already backs "Financial
    // Strength"; the stored schema has no 5th column, so reusing it for
    // "Fundamentals" too would double-count one real column as two bars and
    // make the five bars sum to more than the headline total.
    const display = adaptStoredScore(makeStoredScore({ fundamentalScore: 25 }));
    const fundamentals = display.components.find((c) => c.label === 'Fundamentals');
    expect(fundamentals).toEqual({
      label: 'Fundamentals',
      score: 0.5,
      maxScore: 1,
      note: 'Not tracked yet: placeholder',
    });
  });
});
