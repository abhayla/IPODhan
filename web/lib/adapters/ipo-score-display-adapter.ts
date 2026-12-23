/**
 * Turns a current score (0-100 total, 0-25 components; lib/services/ipo-current-score.ts) into
 * the 0-10 model the score badge and section render. No rating word and no advice (OD-280).
 */

import type { CurrentScore } from '@/lib/services/ipo-current-score';

export interface IPOScoreDisplayComponent {
  label: string;
  score: number;
  maxScore: number;
  /** Set when the value is not a real measurement (e.g. an untracked placeholder). */
  note?: string;
}

export interface IPOScoreDisplayModel {
  /** 0-10, one decimal — the API's own scale. */
  totalScore: number;
  maxScore: 10;
  confidencePercent: number;
  components: IPOScoreDisplayComponent[];
  calculatedAt: Date;
  algorithmVersion: string;
}

/**
 * Confidence-level -> percentage. Mirrors
 * IPOScoreRealtimeRepository.getConfidencePercentage (the repository's own
 * inverse of this mapping) so a stored row's confidence band renders the
 * same percentage the realtime path would have reported.
 */
function confidenceLevelToPercent(level: CurrentScore['confidence']): number {
  switch (level) {
    case 'HIGH':
      return 85;
    case 'MEDIUM':
      return 65;
    case 'LOW':
      return 40;
    default:
      return 50;
  }
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Adapt a stored `ipo_scores` row (0-100 total, 0-25 components) into the
 * section's 0-10 display model. The 4 real columns map onto 4 of the 5
 * realtime components — Valuation reads `sentimentScore` and Market
 * Performance reads `sectorScore` (a deliberate swap, not a bug: the stored
 * schema's 4 columns don't line up 1:1 by name with the realtime 5, so the
 * mapping pairs them by the closest semantic match instead of by name).
 * There is no 5th stored column for Fundamentals, so unlike
 * IPOScoreRealtimeRepository.parseStoredScore (which reuses fundamentalScore
 * a second time, double-counting it against Financial Strength) this adapter
 * uses the SAME 0.5 placeholder the repository's own saveScore path treats
 * as "no fundamentals data" and marks it with an explicit note, rather than
 * silently double-counting a real column as two different bars.
 */
export function adaptStoredScore(row: CurrentScore): IPOScoreDisplayModel {
  const totalScore = round1((row.totalScore / 100) * 10);

  return {
    totalScore,
    maxScore: 10,
    confidencePercent: confidenceLevelToPercent(row.confidence),
    components: [
      { label: 'Financial Strength', score: round1((row.fundamentalScore / 25) * 3), maxScore: 3 },
      { label: 'Valuation', score: round1((row.sentimentScore / 25) * 2), maxScore: 2 },
      { label: 'Subscription Demand', score: round1((row.subscriptionScore / 25) * 2), maxScore: 2 },
      { label: 'Market Performance', score: round1((row.sectorScore / 25) * 2), maxScore: 2 },
      { label: 'Fundamentals', score: 0.5, maxScore: 1, note: 'Not tracked yet: placeholder' },
    ],
    calculatedAt: row.calculatedAt,
    algorithmVersion: row.algorithmVersion,
  };
}
