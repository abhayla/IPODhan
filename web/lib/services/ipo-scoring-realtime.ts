/**
 * Real-Time IPO Scoring Service (Phase 5)
 *
 * Implements dynamic, data-driven IPO quality scoring (0-10 scale) to replace static seed values.
 * Only points an IPO can earn before it lists are scored (OD-291); the raw points
 * are scaled to a total out of 10:
 * 1. Financial Strength (3 points) - Revenue growth, Profitability, ROE
 * 2. Valuation (1 point) - P/E Ratio
 * 3. Subscription Demand (2 points) - Overall subscription, QIB subscription
 * 4. Issue Size (0.5 points)
 *
 * @module ipo-scoring-realtime
 */

import { getDb } from '@/lib/db';
import { ipos, financialData, subscriptions, ipoFinancials, financialStatements, ipoValuation } from '@/lib/db';
import { and, desc, inArray } from 'drizzle-orm';
import { readerVisibleSubscription } from '@ipodhan/shared/utils/subscription-book';
import { RUPEES_PER_CRORE } from '@/lib/utils';
import { gateFinancialData, gateStatements } from '@ipodhan/shared/utils/final-figures';
import { figureEvidenceFor, UNREADABLE_EVIDENCE } from './final-figures-read';
import { hideNotApplicableRows } from '@/lib/ipo-field-applicability';
import { scoreFigures, type ScoreFigures } from './score-figures';
import type { PrintedValuation } from '@ipodhan/shared/utils/valuation';
import type { FinancialStatementRow } from '@ipodhan/shared/repositories/financial-statements-repository';
import { loadReturnProofs } from '@ipodhan/shared/repositories/return-proofs';
import { withProvenReturns } from '@ipodhan/shared/utils/stated-returns';
import { logger } from '@/lib/logger';
import type { IPO, FinancialData, Subscription } from '@/lib/db/types';
import { PUBLIC_IPO_COLUMNS } from '@/lib/db/public-ipo-columns';
import { SCORE_MAX_TOTAL_POINTS } from './score-points';

// ==================== TYPES ====================

/**
 * Score breakdown by component
 */
export interface ScoreComponents {
  financialStrength: number;  // 0-3
  valuation: number;          // 0-1
  subscriptionDemand: number; // 0-2
  fundamentals: number;       // 0-0.5 (issue size)
  total: number;              // 0-10, the points above scaled by SCORE_MAX_POINTS
  confidence: number;         // 0-100 (data completeness)
  breakdown: {
    revenueGrowth?: number;
    profitability?: number;
    roe?: number;
    peValuation?: number;
    overallSubscription?: number;
    qibSubscription?: number;
    issueSize?: number;
  };
}

/**
 * IPO data bundle for scoring
 */
export interface IPODataBundle {
  ipo: IPO;
  financial: FinancialData | null;
  /** `ipo_financials.industry_pe`: the industry figure the P/E is compared with. */
  industryPe: string | null;
  statements: FinancialStatementRow[];
  valuationRows: (PrintedValuation & { pricingEvent: string })[];
  latestSubscription: Subscription | null;
}

// ==================== CONSTANTS ====================

/**
 * Industry average benchmarks (can be made dynamic later)
 */
const INDUSTRY_BENCHMARKS = {
  PE_RATIO: 20,          // Default industry P/E
  REVENUE_GROWTH: 15,    // Target revenue growth %
  PROFIT_MARGIN: 10,     // Target profit margin %
  ROE: 15,               // Target ROE %
} as const;

// ==================== SERVICE CLASS ====================

export class IPOScoringService {
  private db: Awaited<ReturnType<typeof getDb>>;

  constructor(db?: Awaited<ReturnType<typeof getDb>>) {
    this.db = db as Awaited<ReturnType<typeof getDb>>;
  }

  /**
   * Initialize database connection if not provided
   */
  private async ensureDb() {
    if (!this.db) {
      this.db = await getDb();
    }
  }

  /** Score each IPO in `ipoIds` from what is stored now. Nothing is written. */
  async calculateScore(ipoId: string): Promise<ScoreComponents> {
    const data = (await this.fetchBundles([ipoId])).get(ipoId);
    if (!data) {
      throw new Error(`IPO not found: ${ipoId}`);
    }
    return this.scoreBundle(data);
  }

  scoreBundle(data: IPODataBundle, now: Date = new Date()): ScoreComponents {
    const figures = scoreFigures(data, now);
    // Calculate individual components
    const financialStrength = this.calculateFinancialStrength(figures);
    const valuation = this.calculateValuation(figures, data.industryPe);
    const subscriptionDemand = this.calculateSubscriptionDemand(data);
    const fundamentals = this.calculateFundamentals(data);

    // Calculate total score
    const points =
      financialStrength.score + valuation.score + subscriptionDemand.score + fundamentals.score;
    const total = this.roundToDecimal((points / SCORE_MAX_TOTAL_POINTS) * 10, 1);

    // Calculate confidence (data completeness)
    const confidence = this.calculateConfidence(data, figures);

    return {
      financialStrength: financialStrength.score,
      valuation: valuation.score,
      subscriptionDemand: subscriptionDemand.score,
      fundamentals: fundamentals.score,
      total,
      confidence,
      breakdown: {
        ...financialStrength.breakdown,
        ...valuation.breakdown,
        ...subscriptionDemand.breakdown,
        ...fundamentals.breakdown,
      },
    };
  }

  /**
   * The inputs of many IPOs in a fixed number of queries, never one per IPO.
   */
  async fetchBundles(ipoIds: string[]): Promise<Map<string, IPODataBundle>> {
    const bundles = new Map<string, IPODataBundle>();
    if (ipoIds.length === 0) return bundles;
    await this.ensureDb();

    const [ipoRows, financial, enhanced, subs, statements, valuations] = await Promise.all([
      this.db.select(PUBLIC_IPO_COLUMNS).from(ipos).where(inArray(ipos.id, ipoIds)),
      this.db.select().from(financialData).where(inArray(financialData.ipoId, ipoIds)),
      this.db.select().from(ipoFinancials).where(inArray(ipoFinancials.ipoId, ipoIds)),
      // #358: the same tie-break as the detail page's "latest" reading.
      // One row per IPO: subscriptions holds thousands of readings.
      this.db
        .selectDistinctOn([subscriptions.ipoId])
        .from(subscriptions)
        .where(and(inArray(subscriptions.ipoId, ipoIds), readerVisibleSubscription()))
        .orderBy(subscriptions.ipoId, desc(subscriptions.timestamp), desc(subscriptions.totalSubscription), desc(subscriptions.id)),
      this.db.select().from(financialStatements).where(inArray(financialStatements.ipoId, ipoIds)),
      this.db.select().from(ipoValuation).where(inArray(ipoValuation.ipoId, ipoIds)),
    ]);

    // A figure not tied to a final document neither scores nor shows, as on the IPO page.
    const evidence = await figureEvidenceFor(this.db, ipoIds);
    // As on the page, an ROE or RoNW with no current read behind it neither scores nor vouches (E-roe-tile-blank).
    const proofs = await loadReturnProofs(this.db, ipoIds).catch((error: unknown) => {
      logger.error(
        { ipoIds: ipoIds.join(','), error: error instanceof Error ? error.message : String(error) },
        'Return proofs could not be read: statement ROE stays blank'
      );
      return [];
    });

    const first = <T extends { ipoId: string | null }>(rows: T[], id: string): T | null =>
      rows.find((r) => r.ipoId === id) ?? null;

    for (const ipo of ipoRows) {
      const figureEvidence = evidence.get(ipo.id) ?? UNREADABLE_EVIDENCE;
      const own = <T extends { ipoId: string | null }>(table: string, rows: readonly T[]) =>
        hideNotApplicableRows(ipo, table, rows.filter((r) => r.ipoId === ipo.id));
      bundles.set(ipo.id, {
        ipo: ipo as IPO,
        // The same gates as the page: not applicable to this type, or not proven final, does not score.
        financial: gateFinancialData(ipo as IPO, hideNotApplicableRows(ipo, 'financial_data', first(financial, ipo.id)), figureEvidence),
        industryPe: first(enhanced, ipo.id)?.industryPe ?? null,
        statements: gateStatements(
          ipo as IPO,
          withProvenReturns(
            own('financial_statements', statements) as unknown as FinancialStatementRow[],
            proofs.filter((p) => p.ipoId === ipo.id),
            figureEvidence.adminHeld
          ),
          figureEvidence
        ),
        valuationRows: own('ipo_valuation', valuations),
        latestSubscription: first(subs, ipo.id),
      });
    }
    return bundles;
  }

  /**
   * Component 1: Financial Strength (0-3 points)
   * - Revenue growth (1 point)
   * - Profitability (1 point)
   * - ROE (1 point)
   */
  private calculateFinancialStrength(figures: ScoreFigures): { score: number; breakdown: any } {
    let score = 0;
    const breakdown: any = {};

    const { revenuePrior: revenue2023, revenueLatest: revenue2024, profitLatest: profit2024, roe } = figures;

    // 1. Revenue growth (1 point)
    if (revenue2023 && revenue2024 && revenue2023 > 0) {
      const revenueGrowth = ((revenue2024 - revenue2023) / revenue2023) * 100;
      breakdown.revenueGrowth = this.roundToDecimal(revenueGrowth, 2);

      if (revenueGrowth > 30) score += 1.0;
      else if (revenueGrowth > 15) score += 0.7;
      else if (revenueGrowth > 5) score += 0.4;
      // else 0
    }

    // 2. Profitability (1 point)
    if (revenue2024 && profit2024 && revenue2024 > 0) {
      const profitMargin = (profit2024 / revenue2024) * 100;
      breakdown.profitability = this.roundToDecimal(profitMargin, 2);

      if (profitMargin > 20) score += 1.0;
      else if (profitMargin > 10) score += 0.7;
      else if (profitMargin > 5) score += 0.4;
      // else 0
    }

    // 3. ROE (1 point)
    if (roe !== null) {
      breakdown.roe = this.roundToDecimal(roe, 2);

      if (roe > 20) score += 1.0;
      else if (roe > 15) score += 0.8;
      else if (roe > 10) score += 0.5;
      // else 0
    }

    return { score: this.roundToDecimal(score, 2), breakdown };
  }

  /**
   * Component 2: Valuation (0-1 point) - P/E Ratio vs Industry.
   * Price-to-book is not an input: no job writes it (OD-291).
   */
  private calculateValuation(figures: ScoreFigures, industry: string | null): { score: number; breakdown: any } {
    let score = 0;
    const breakdown: any = {};

    const { peRatio } = figures;
    const industryPE = this.toNumber(industry) || INDUSTRY_BENCHMARKS.PE_RATIO;

    if (peRatio !== null && industryPE > 0) {
      const peDiff = Math.abs(peRatio - industryPE) / industryPE;
      breakdown.peValuation = this.roundToDecimal(peDiff * 100, 2);

      if (peDiff < 0.1) score += 1.0;        // Within ±10%
      else if (peDiff < 0.2) score += 0.7;   // Within ±20%
      else if (peDiff < 0.3) score += 0.4;   // Within ±30%
      // else 0
    }

    return { score: this.roundToDecimal(score, 2), breakdown };
  }

  /**
   * Component 3: Subscription Demand (0-2 points)
   * - Overall subscription (1 point)
   * - QIB subscription (1 point)
   */
  private calculateSubscriptionDemand(data: IPODataBundle): { score: number; breakdown: any } {
    const { latestSubscription } = data;
    let score = 0;
    const breakdown: any = {};

    if (!latestSubscription) {
      return { score: 0, breakdown };
    }

    const totalSub = this.toNumber(latestSubscription.totalSubscription);
    const qibSub = this.toNumber(latestSubscription.qibSubscription);

    // 1. Overall subscription (1 point)
    if (totalSub !== null) {
      breakdown.overallSubscription = this.roundToDecimal(totalSub, 2);

      if (totalSub > 100) score += 1.0;
      else if (totalSub > 50) score += 0.8;
      else if (totalSub > 20) score += 0.6;
      else if (totalSub > 10) score += 0.4;
      else if (totalSub > 5) score += 0.2;
      // else 0
    }

    // 2. QIB subscription (1 point)
    if (qibSub !== null) {
      breakdown.qibSubscription = this.roundToDecimal(qibSub, 2);

      if (qibSub > 50) score += 1.0;
      else if (qibSub > 30) score += 0.8;
      else if (qibSub > 10) score += 0.5;
      else score += 0.2;
    }

    return { score: this.roundToDecimal(score, 2), breakdown };
  }

  /**
   * Component 4: Issue size (0-0.5 points). Company age is not scored: no field holds it.
   */
  private calculateFundamentals(data: IPODataBundle): { score: number; breakdown: any } {
    const { ipo } = data;
    let score = 0;
    const breakdown: any = {};

    // 1. Issue size (0.5 points)
    //
    // F-95 (item 11 / OD-20): the thresholds below are CRORE figures and
    // `ipos.issue_size` is stored in RUPEES, so this compared two different
    // units and every real IPO cleared "> 1000". Measured on staging
    // 2026-09-21: 314 of 366 rows hold a rupee-shaped value, and the smallest
    // genuine one (Rs1.48 Cr) is still 14,797x the top threshold — the
    // component was constant for every IPO on the site and ranked nothing.
    //
    // Converted at the READ, using the single `RUPEES_PER_CRORE` the rest of
    // web/ already shares, rather than restating the thresholds in rupees:
    // OD-20 makes crore the stored unit, so a crore-denominated comparison is
    // the one that survives the migration. `breakdown.issueSize` now reports
    // crore too, which is what its label always claimed.
    const issueSizeRupees = this.toNumber(ipo.issueSize);
    if (issueSizeRupees !== null) {
      const issueSizeCrore = issueSizeRupees / RUPEES_PER_CRORE;
      breakdown.issueSize = this.roundToDecimal(issueSizeCrore, 2);

      if (issueSizeCrore > 1000) score += 0.5;
      else if (issueSizeCrore > 500) score += 0.4;
      else if (issueSizeCrore > 100) score += 0.3;
      else score += 0.2;
    }

    return { score: this.roundToDecimal(score, 2), breakdown };
  }

  /**
   * Calculate confidence score based on data completeness
   */
  private calculateConfidence(data: IPODataBundle, figures: ScoreFigures): number {
    const { latestSubscription: s, ipo } = data;
    const fields = [
      figures.revenuePrior,
      figures.revenueLatest,
      figures.profitLatest,
      figures.roe,
      figures.peRatio,
      s?.totalSubscription,
      s?.qibSubscription,
      ipo.issueSize,
    ];

    const completed = fields.filter((f) => f !== null && f !== undefined).length;
    return Math.round((completed / fields.length) * 100);
  }

  /**
   * Helper: Convert value to number or null
   */
  private toNumber(value: any): number | null {
    if (value === null || value === undefined) return null;
    const num = typeof value === 'string' ? parseFloat(value) : Number(value);
    return isNaN(num) ? null : num;
  }

  /**
   * Helper: Round to specified decimal places
   */
  private roundToDecimal(value: number, decimals: number): number {
    const factor = Math.pow(10, decimals);
    return Math.round(value * factor) / factor;
  }
}
