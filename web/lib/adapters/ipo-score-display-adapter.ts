/**
 * Turns a current score (0-100 total, 0-25 components; lib/services/ipo-current-score.ts) into
 * the 0-10 model the score badge and section render. No rating word and no advice (OD-280).
 */

import type { CurrentScore } from '@/lib/services/ipo-current-score';
import { SCORE_MAX_POINTS } from '@/lib/services/score-points';

export interface IPOScoreDisplayComponent {
  label: string;
  score: number;
  maxScore: number;
}

export interface IPOScoreDisplayModel {
  /** 0-10, one decimal — the API's own scale. */
  totalScore: number;
  maxScore: 10;
  components: IPOScoreDisplayComponent[];
  calculatedAt: Date;
  algorithmVersion: string;
}

const round = (value: number, decimals: number) => Math.round(value * 10 ** decimals) / 10 ** decimals;

/** A current score (0-100 total, 0-25 components) as the section's 0-10 display model. */
export function adaptStoredScore(row: CurrentScore): IPOScoreDisplayModel {
  const points = (of25: number, component: keyof typeof SCORE_MAX_POINTS, label: string) => ({
    label,
    score: round((of25 / 25) * SCORE_MAX_POINTS[component], 2),
    maxScore: SCORE_MAX_POINTS[component],
  });

  return {
    totalScore: round(row.totalScore / 10, 1),
    maxScore: 10,
    components: [
      points(row.fundamentalScore, 'financialStrength', 'Financial Strength'),
      points(row.sentimentScore, 'valuation', 'Valuation (P/E)'),
      points(row.subscriptionScore, 'subscriptionDemand', 'Subscription Demand'),
      points(row.issueSizeScore, 'fundamentals', 'Issue Size'),
    ],
    calculatedAt: row.calculatedAt,
    algorithmVersion: row.algorithmVersion,
  };
}
