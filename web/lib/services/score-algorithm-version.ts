// OD-172: the realtime score dropped its GMP input. A stored ipo_scores row written by
// any other algorithm version (realtime-v1.0 and the seeded 1.0.0 rows included GMP in
// market performance or sentiment) is stale: readers ignore it and the score is recomputed.
// OD-291: listing gain, price-to-book and the company-age placeholder left the score.
export const SCORE_ALGORITHM_VERSION = 'realtime-v3.0';

export function isCurrentScoreVersion(algorithmVersion: string | null | undefined): boolean {
  return algorithmVersion === SCORE_ALGORITHM_VERSION;
}
