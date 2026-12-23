/**
 * Real-Time IPO Scoring Service (Phase 5)
 *
 * Implements dynamic, data-driven IPO quality scoring (0-10 scale) to replace static seed values.
 * Scoring methodology based on 5 key components:
 * 1. Financial Strength (3 points) - Revenue growth, Profitability, ROE
 * 2. Valuation (2 points) - P/E Ratio, Price-to-Book
 * 3. Subscription Demand (2 points) - Overall subscription, QIB subscription
 * 4. Market Performance (2 points) - Listing gains (no grey market premium input, OD-172)
 * 5. Company Fundamentals (1 point) - Issue size, Company age
 *
 * @module ipo-scoring-realtime
 */

import { getDb } from '@/lib/db';
import { servedListingDay } from '@ipodhan/shared/utils/listing-day';
import { ipos, financialData, subscriptions, listingPerformance, ipoFinancials } from '@/lib/db';
import { and, desc, inArray } from 'drizzle-orm';
import { readerVisibleSubscription } from '@ipodhan/shared/utils/subscription-book';
import { RUPEES_PER_CRORE } from '@/lib/utils';
import { sanitizeFinancialRatios } from '@ipodhan/shared/utils/financial-sanity';
import { gateFinancialData } from '@ipodhan/shared/utils/final-figures';
import { figureEvidenceFor, UNREADABLE_EVIDENCE } from './final-figures-read';
import { hideUnprovenPeriodFigures } from '@ipodhan/shared/utils/kpi-period';
import type { IPO, FinancialData, Subscription, ListingPerformance, IpoFinancials } from '@/lib/db/types';
import { PUBLIC_IPO_COLUMNS } from '@/lib/db/public-ipo-columns';

// ==================== TYPES ====================

/**
 * Score breakdown by component
 */
export interface ScoreComponents {
  financialStrength: number;  // 0-3
  valuation: number;          // 0-2
  subscriptionDemand: number; // 0-2
  marketPerformance: number;  // 0-2
  fundamentals: number;       // 0-1
  total: number;              // 0-10
  confidence: number;         // 0-100 (data completeness)
  breakdown: {
    revenueGrowth?: number;
    profitability?: number;
    roe?: number;
    peValuation?: number;
    priceToBook?: number;
    overallSubscription?: number;
    qibSubscription?: number;
    listingGains?: number;
    issueSize?: number;
    companyAge?: number;
  };
}

/**
 * IPO data bundle for scoring
 */
export interface IPODataBundle {
  ipo: IPO;
  financial: FinancialData | null;
  enhancedFinancial: IpoFinancials | null;
  latestSubscription: Subscription | null;
  listing: ListingPerformance | null;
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

  scoreBundle(data: IPODataBundle): ScoreComponents {
    // Calculate individual components
    const financialStrength = this.calculateFinancialStrength(data);
    const valuation = this.calculateValuation(data);
    const subscriptionDemand = this.calculateSubscriptionDemand(data);
    const marketPerformance = this.calculateMarketPerformance(data);
    const fundamentals = this.calculateFundamentals(data);

    // Calculate total score
    const total = this.roundToDecimal(
      financialStrength.score +
      valuation.score +
      subscriptionDemand.score +
      marketPerformance.score +
      fundamentals.score,
      1
    );

    // Calculate confidence (data completeness)
    const confidence = this.calculateConfidence(data);

    return {
      financialStrength: financialStrength.score,
      valuation: valuation.score,
      subscriptionDemand: subscriptionDemand.score,
      marketPerformance: marketPerformance.score,
      fundamentals: fundamentals.score,
      total,
      confidence,
      breakdown: {
        ...financialStrength.breakdown,
        ...valuation.breakdown,
        ...subscriptionDemand.breakdown,
        ...marketPerformance.breakdown,
        ...fundamentals.breakdown,
      },
    };
  }

  /**
   * The inputs of many IPOs in five queries.
   */
  async fetchBundles(ipoIds: string[]): Promise<Map<string, IPODataBundle>> {
    const bundles = new Map<string, IPODataBundle>();
    if (ipoIds.length === 0) return bundles;
    await this.ensureDb();

    const [ipoRows, financial, enhanced, subs, listing] = await Promise.all([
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
      this.db.select().from(listingPerformance).where(inArray(listingPerformance.ipoId, ipoIds)),
    ]);

    // A figure not tied to a final document neither scores nor shows, as on the IPO page.
    const evidence = await figureEvidenceFor(this.db, ipoIds);

    const first = <T extends { ipoId: string | null }>(rows: T[], id: string): T | null =>
      rows.find((r) => r.ipoId === id) ?? null;

    for (const ipo of ipoRows) {
      const enhancedRow = first(enhanced, ipo.id);
      bundles.set(ipo.id, {
        ipo: ipo as IPO,
        // The same figure check the pages use: an impossible ratio neither scores nor shows.
        financial: hideUnprovenPeriodFigures(sanitizeFinancialRatios(
          gateFinancialData(ipo as IPO, first(financial, ipo.id), evidence.get(ipo.id) ?? UNREADABLE_EVIDENCE),
          {}
        )),
        enhancedFinancial: enhancedRow
          ? { ...enhancedRow, roePercentage: sanitizeFinancialRatios({ roe: enhancedRow.roePercentage }, {})!.roe }
          : null,
        latestSubscription: first(subs, ipo.id),
        listing: servedListingDay(first(listing, ipo.id)) ?? null,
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
  private calculateFinancialStrength(data: IPODataBundle): { score: number; breakdown: any } {
    const { financial, enhancedFinancial } = data;
    let score = 0;
    const breakdown: any = {};

    // Use enhanced financial data first, fallback to basic financial data
    const revenue2023 = this.toNumber(enhancedFinancial?.revenueFy2 || financial?.revenueFy2023);
    const revenue2024 = this.toNumber(enhancedFinancial?.revenueFy3 || financial?.revenueFy2024);
    const profit2023 = this.toNumber(enhancedFinancial?.profitFy2 || financial?.profitFy2023);
    const profit2024 = this.toNumber(enhancedFinancial?.profitFy3 || financial?.profitFy2024);
    const roe = this.toNumber(enhancedFinancial?.roePercentage || financial?.roe);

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
   * Component 2: Valuation (0-2 points)
   * - P/E Ratio vs Industry (1 point)
   * - Price-to-Book (1 point)
   */
  private calculateValuation(data: IPODataBundle): { score: number; breakdown: any } {
    const { financial, enhancedFinancial } = data;
    let score = 0;
    const breakdown: any = {};

    const peRatio = this.toNumber(enhancedFinancial?.peRatio || financial?.peRatio);
    const industryPE = this.toNumber(enhancedFinancial?.industryPe) || INDUSTRY_BENCHMARKS.PE_RATIO;
    const pbRatio = this.toNumber(enhancedFinancial?.pbRatio);

    // 1. P/E Ratio comparison (1 point)
    if (peRatio !== null && industryPE > 0) {
      const peDiff = Math.abs(peRatio - industryPE) / industryPE;
      breakdown.peValuation = this.roundToDecimal(peDiff * 100, 2);

      if (peDiff < 0.1) score += 1.0;        // Within ±10%
      else if (peDiff < 0.2) score += 0.7;   // Within ±20%
      else if (peDiff < 0.3) score += 0.4;   // Within ±30%
      // else 0
    }

    // 2. Price-to-Book (1 point)
    if (pbRatio !== null) {
      breakdown.priceToBook = this.roundToDecimal(pbRatio, 2);

      if (pbRatio < 3) score += 1.0;
      else if (pbRatio < 5) score += 0.7;
      else if (pbRatio < 8) score += 0.4;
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
   * Component 4: Market Performance (0-2 points) - listing gains only.
   * Grey market premium is not an input (OD-172), so an IPO that has not listed
   * scores 0 here.
   */
  private calculateMarketPerformance(data: IPODataBundle): { score: number; breakdown: any } {
    const { listing } = data;
    let score = 0;
    const breakdown: any = {};

    if (listing) {
      const gains = this.toNumber(listing.listingGainPercent);
      if (gains !== null) {
        breakdown.listingGains = this.roundToDecimal(gains, 2);

        if (gains > 50) score += 2.0;
        else if (gains > 30) score += 1.6;
        else if (gains > 10) score += 1.0;
        else if (gains > 0) score += 0.4;
        // else 0 (negative listing)
      }
    }

    return { score: this.roundToDecimal(score, 2), breakdown };
  }

  /**
   * Component 5: Company Fundamentals (0-1 point)
   * - Issue size (0.5 points)
   * - Company age (0.5 points)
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

    // 2. Company age (0.5 points)
    // Note: Company age field doesn't exist in schema, skip for now
    // In production, calculate from incorporation date or founded year
    // For now, award partial credit
    score += 0.25; // Placeholder

    return { score: this.roundToDecimal(score, 2), breakdown };
  }

  /**
   * Calculate confidence score based on data completeness
   */
  private calculateConfidence(data: IPODataBundle): number {
    const fields = [
      data.financial?.revenueFy2023,
      data.financial?.revenueFy2024,
      data.financial?.profitFy2023,
      data.financial?.profitFy2024,
      data.financial?.roe,
      data.financial?.peRatio,
      data.enhancedFinancial?.pbRatio,
      data.latestSubscription?.totalSubscription,
      data.latestSubscription?.qibSubscription,
      data.listing?.listingGainPercent,
      data.ipo.issueSize,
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
