/**
 * The IPODhan score as it may be shown to a reader: worked out from the inputs stored now, and
 * only when every scored input is present and current (OD-280). Otherwise there is no score.
 * No verdict and no advice text. The `ipo_scores` table is not read.
 */
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { SCORE_MAX_POINTS } from './score-points';
import { IPOScoringService, type IPODataBundle, type ScoreComponents } from './ipo-scoring-realtime';
import { scoreFigures } from './score-figures';
import { SCORE_ALGORITHM_VERSION } from './score-algorithm-version';
import type { IPOScore } from '@/lib/db/types';

/** The four component fields are each on 0-25, a share of that component's most points. */
export type CurrentScore = Omit<IPOScore, 'verdict' | 'reasoning' | 'sectorScore'> & {
  issueSizeScore: number;
};

export interface CurrentScoreResult {
  score: CurrentScore | null;
  components: ScoreComponents | null;
  missing: string[];
}

/** While bidding is open a reading older than this is not current. */
const OPEN_READING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const present = (v: unknown) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

function subscriptionIsCurrent({ ipo, latestSubscription: s }: IPODataBundle, now: Date): boolean {
  if (!s || !present(s.totalSubscription) || !present(s.qibSubscription)) return false;
  const readAt = new Date(s.timestamp);
  if (ipo.status === 'OPEN') return now.getTime() - readAt.getTime() <= OPEN_READING_MAX_AGE_MS;
  // Bidding over: only a reading from the close day or later can be the final figure.
  return Boolean(ipo.closeDate) && istDayIso(readAt) >= String(ipo.closeDate).slice(0, 10);
}

/** The inputs without which the number would understate an IPO: every scored one (OD-280, OD-291). */
export function missingScoreInputs(data: IPODataBundle, now: Date): string[] {
  const { ipo } = data;
  const f = scoreFigures(data, now);
  const missing: string[] = [];
  // A zero revenue gives no growth or margin, so it does not count as held.
  if (!f.revenuePrior || !f.revenueLatest) missing.push('revenue');
  if (f.profitLatest === null) missing.push('profit');
  if (f.roe === null) missing.push('roe');
  if (f.peRatio === null) missing.push('peRatio');
  if (!present(ipo.issueSize)) missing.push('issueSize');
  if (!subscriptionIsCurrent(data, now)) missing.push('subscription');
  return missing;
}

const scorer = new IPOScoringService();

export function currentScore(data: IPODataBundle, now: Date = new Date()): CurrentScoreResult {
  const missing = missingScoreInputs(data, now);
  if (missing.length > 0) return { score: null, components: null, missing };
  const c = scorer.scoreBundle(data, now);
  const of25 = (v: number, component: keyof typeof SCORE_MAX_POINTS) => (v / SCORE_MAX_POINTS[component]) * 25;
  return {
    missing,
    components: c,
    score: {
      id: data.ipo.id,
      ipoId: data.ipo.id,
      totalScore: Math.round(c.total * 10),
      fundamentalScore: of25(c.financialStrength, 'financialStrength'),
      sentimentScore: of25(c.valuation, 'valuation'),
      subscriptionScore: of25(c.subscriptionDemand, 'subscriptionDemand'),
      issueSizeScore: of25(c.fundamentals, 'fundamentals'),
      confidence: c.confidence >= 75 ? 'HIGH' : c.confidence >= 50 ? 'MEDIUM' : 'LOW',
      algorithmVersion: SCORE_ALGORITHM_VERSION,
      calculatedAt: now,
      createdAt: now,
      updatedAt: now,
    },
  };
}

type ScoringDb = ConstructorParameters<typeof IPOScoringService>[0];

async function loadResults(db: ScoringDb, ipoIds: string[]): Promise<Map<string, CurrentScoreResult>> {
  const bundles = await new IPOScoringService(db).fetchBundles(ipoIds);
  return new Map([...bundles].map(([id, data]) => [id, currentScore(data)]));
}

export async function loadCurrentScore(db: ScoringDb, ipoId: string): Promise<CurrentScoreResult | null> {
  return (await loadResults(db, [ipoId])).get(ipoId) ?? null;
}

/** Only the IPOs that have a showable score are in the map. */
export async function loadCurrentScores(db: ScoringDb, ipoIds: string[]): Promise<Map<string, CurrentScore>> {
  const scores = new Map<string, CurrentScore>();
  for (const [id, r] of await loadResults(db, ipoIds)) if (r.score) scores.set(id, r.score);
  return scores;
}
