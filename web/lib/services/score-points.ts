/** The most raw points each score component can give (OD-291). Safe to import on the client. */
export const SCORE_MAX_POINTS = {
  financialStrength: 3,
  valuation: 1,
  subscriptionDemand: 2,
  fundamentals: 0.5,
} as const;

export const SCORE_MAX_TOTAL_POINTS = Object.values(SCORE_MAX_POINTS).reduce((a: number, b: number) => a + b, 0);
