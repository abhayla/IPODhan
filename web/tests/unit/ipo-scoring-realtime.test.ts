/**
 * Unit Tests: Real-Time IPO Scoring Service (Phase 5)
 *
 * Tests cover:
 * - Financial strength calculation (revenue growth, profitability, ROE)
 * - Valuation assessment (P/E ratio, price-to-book)
 * - Subscription demand scoring (overall, QIB)
 * - Market performance evaluation (listing gains only; no GMP since OD-172)
 * - Company fundamentals (issue size, age)
 * - Score aggregation
 * - Confidence calculation based on data completeness
 *
 * @module tests/unit/ipo-scoring-realtime
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { IPOScoringService } from '@/lib/services/ipo-scoring-realtime';
import type { IPO, FinancialData, Subscription, ListingPerformance, IpoFinancials } from '@/lib/db/types';
import { mockIPO } from '@/lib/db/types';

// ==================== TEST DATA FIXTURES ====================

const mockIPOData = mockIPO({
  id: 'test-ipo-id',
  companyName: 'Test Company Ltd',
  slug: 'test-company-ipo',
  segment: 'MAINBOARD',
  offeringType: 'IPO',
  status: 'OPEN',
  // F-95: `ipos.issue_size` is stored in RUPEES and that is what production
  // passes in. The fixture said 1500 and called it Rs1500 Cr, which is the
  // same unit confusion the code had. Rs1,500 Cr in rupees:
  issueSize: 15_000_000_000,
  priceRangeMin: 100,
  priceRangeMax: 120,
  lotSize: 100,
  openDate: new Date('2025-10-15'),
  closeDate: new Date('2025-10-18'),
  createdAt: new Date(),
  updatedAt: new Date(),
});

const mockFinancialData: FinancialData = {
  id: 'fin-id',
  ipoId: 'test-ipo-id',
  revenueFy2022: 800,
  revenueFy2023: 1000,
  revenueFy2024: 1400, // 40% growth
  profitFy2022: 80,
  profitFy2023: 120,
  profitFy2024: 210, // 15% margin, 75% growth
  netWorth: 500,
  peRatio: 22,
  eps: 15,
  roe: 25, // 25% ROE
  debtToEquity: 0.5,
  reservesAndSurplus: 300,
  totalAssets: 1200,
  totalBorrowing: 250,
};

const mockEnhancedFinancial: IpoFinancials = {
  id: 'enh-fin-id',
  ipoId: 'test-ipo-id',
  revenueFy1: 800,
  revenueFy2: 1000,
  revenueFy3: 1400,
  profitFy1: 80,
  profitFy2: 120,
  profitFy3: 210,
  peRatio: 22,
  roePercentage: 25,
  debtToEquity: 0.5,
  pbRatio: 2.8, // Good P/B ratio
  rocePercentage: 22,
  industryPe: 20,
  peerCompanies: ['Peer A', 'Peer B'],
  financialYearEnd: 'March',
  createdAt: new Date(),
  updatedAt: new Date(),
};

const mockSubscription: Subscription = {
  id: 'sub-id',
  ipoId: 'test-ipo-id',
  timestamp: new Date(),
  qibSubscription: 45, // 45x QIB
  niiSubscription: 25,
  retailSubscription: 15,
  totalSubscription: 85, // 85x total
  employeeSubscription: null,
  othersSubscription: null,
  anchorInvestorSubscription: null,
  retailHNISubscription: null,
  retailOthersSubscription: null,
  bNIISubscription: null,
  sNIISubscription: null,
  totalApplications: 150000,
  totalSharesBid: 500000000,
  sharesOffered: 6000000,
};

const mockListingPerformance: ListingPerformance = {
  id: 'listing-id',
  ipoId: 'test-ipo-id',
  symbol: 'TESTCO',
  companyName: 'Test Company Ltd',
  listingDate: new Date('2025-10-25'),
  listingPrice: 165,
  issuePrice: 120,
  listingGainPercent: 37.5, // 37.5% listing gain
  currentPrice: 170,
  currentPriceBse: 170,
  currentPriceNse: 171,
  currentGainPercent: 41.67,
  dataSource: 'SCRAPER',
  createdAt: new Date(),
  updatedAt: new Date(),
  lastUpdated: new Date(),
};

// ==================== TESTS ====================

describe('IPOScoringService', () => {
  let service: IPOScoringService;

  beforeEach(() => {
    service = new IPOScoringService();
  });

  describe('Financial Strength Calculation', () => {
    it('should award full points for strong financials', () => {
      const data = {
        ipo: mockIPOData,
        financial: mockFinancialData,
        enhancedFinancial: mockEnhancedFinancial,
        latestSubscription: null,
        listing: null,
      };

      const result = service['calculateFinancialStrength'](data);

      // Revenue growth > 30% (1.0) + Profit margin > 20% (0) + ROE > 20% (1.0)
      // Expected: ~2.0-2.5 points
      expect(result.score).toBeGreaterThan(1.8);
      expect(result.score).toBeLessThanOrEqual(3.0);
      expect(result.breakdown.revenueGrowth).toBeCloseTo(40, 1);
      expect(result.breakdown.profitability).toBeCloseTo(15, 1);
      expect(result.breakdown.roe).toBe(25);
    });

    it('should award partial points for moderate financials', () => {
      const weakerFinancial = {
        ...mockFinancialData,
        revenueFy2024: 1100, // 10% growth
        profitFy2024: 88,    // 8% margin
        roe: 12,             // 12% ROE
      };

      const data = {
        ipo: mockIPOData,
        financial: weakerFinancial,
        enhancedFinancial: null,
        latestSubscription: null,
        listing: null,
      };

      const result = service['calculateFinancialStrength'](data);

      // Revenue growth 10% (0.4) + Profit margin 8% (0.4) + ROE 12% (0.5)
      // Expected: ~1.3 points
      expect(result.score).toBeGreaterThan(1.0);
      expect(result.score).toBeLessThan(2.0);
    });

    it('should return 0 when financial data is missing', () => {
      const data = {
        ipo: mockIPOData,
        financial: null,
        enhancedFinancial: null,
        latestSubscription: null,
        listing: null,
      };

      const result = service['calculateFinancialStrength'](data);

      expect(result.score).toBe(0);
      expect(result.breakdown).toEqual({});
    });
  });

  describe('Valuation Assessment', () => {
    it('should award full points for attractive valuation', () => {
      const data = {
        ipo: mockIPOData,
        financial: mockFinancialData,
        enhancedFinancial: mockEnhancedFinancial,
        latestSubscription: null,
        listing: null,
      };

      const result = service['calculateValuation'](data);

      // P/E 22 vs industry 20 is exactly 10% off = 0.7; price-to-book is not scored (OD-291)
      expect(result.score).toBe(0.7);
      expect(result.breakdown).not.toHaveProperty('priceToBook');
    });

    it('should award partial points for fair valuation', () => {
      const fairValuation = {
        ...mockEnhancedFinancial,
        peRatio: 25,  // 25% above industry PE
        pbRatio: 4.5, // Moderate P/B
      };

      const data = {
        ipo: mockIPOData,
        financial: null,
        enhancedFinancial: fairValuation,
        latestSubscription: null,
        listing: null,
      };

      const result = service['calculateValuation'](data);

      // P/E 25% off the industry = 0.4
      expect(result.score).toBe(0.4);
    });

    it('should penalize expensive valuation', () => {
      const expensiveValuation = {
        ...mockEnhancedFinancial,
        peRatio: 35,  // 75% above industry PE
        pbRatio: 9.5, // High P/B
      };

      const data = {
        ipo: mockIPOData,
        financial: null,
        enhancedFinancial: expensiveValuation,
        latestSubscription: null,
        listing: null,
      };

      const result = service['calculateValuation'](data);

      // 75% off the industry P/E scores nothing
      expect(result.score).toBeLessThan(0.5);
    });
  });

  describe('Subscription Demand Scoring', () => {
    it('should award full points for oversubscription > 100x', () => {
      const heavySubscription = {
        ...mockSubscription,
        totalSubscription: 120, // 120x
        qibSubscription: 60,    // 60x
      };

      const data = {
        ipo: mockIPOData,
        financial: null,
        enhancedFinancial: null,
        latestSubscription: heavySubscription,
        listing: null,
      };

      const result = service['calculateSubscriptionDemand'](data);

      // Total 120x (1.0) + QIB 60x (1.0) = 2.0
      expect(result.score).toBe(2.0);
      expect(result.breakdown.overallSubscription).toBe(120);
      expect(result.breakdown.qibSubscription).toBe(60);
    });

    it('should award partial points for moderate subscription', () => {
      const data = {
        ipo: mockIPOData,
        financial: null,
        enhancedFinancial: null,
        latestSubscription: mockSubscription, // 85x total, 45x QIB
        listing: null,
      };

      const result = service['calculateSubscriptionDemand'](data);

      // Total 85x (0.8) + QIB 45x (0.8) = 1.6
      expect(result.score).toBeCloseTo(1.6, 1);
    });

    it('should return 0 when subscription data is missing', () => {
      const data = {
        ipo: mockIPOData,
        financial: null,
        enhancedFinancial: null,
        latestSubscription: null,
        listing: null,
      };

      const result = service['calculateSubscriptionDemand'](data);

      expect(result.score).toBe(0);
    });
  });

  // OD-291 (design log D85): only points an IPO can earn before it lists are scored.
  describe('Scale counts only earnable points (OD-291)', () => {
    const best = {
      ipo: { ...mockIPOData, issueSize: 25_000_000_000 },
      financial: null,
      enhancedFinancial: { ...mockEnhancedFinancial, revenueFy3: 1400, profitFy3: 350, peRatio: 20, roePercentage: 25 },
      latestSubscription: { ...mockSubscription, totalSubscription: 120, qibSubscription: 60 },
    };

    it('an IPO with the best value of every input scores 10 out of 10', () => {
      expect(service.scoreBundle(best as never).total).toBe(10);
    });

    it('listing gain and price-to-book do not change the score', () => {
      const base = service.scoreBundle(best as never);
      const changed = service.scoreBundle({
        ...best,
        enhancedFinancial: { ...best.enhancedFinancial, pbRatio: 99 },
        listing: { ...mockListingPerformance, listingGainPercent: -40 },
      } as never);
      expect(changed.total).toBe(base.total);
      expect(changed.breakdown).not.toHaveProperty('priceToBook');
      expect(changed.breakdown).not.toHaveProperty('listingGains');
    });

    it('scales the raw points (6.5 at most) to 10', () => {
      const data = { ...best, latestSubscription: { ...best.latestSubscription, totalSubscription: 1, qibSubscription: 1 } };
      // financial 3 + P/E 1 + subscription 0.2 + issue size 0.5 = 4.7 of 6.5 points
      expect(service.scoreBundle(data as never).total).toBe(7.2);
    });
  });

  describe('Company Fundamentals', () => {
    it('should award full points for large issue size', () => {
      const largeIPO = {
        ...mockIPOData,
        // F-95: stored in RUPEES, like every real row. Rs2,500 Cr.
        issueSize: 25_000_000_000,
      };

      const data = {
        ipo: largeIPO,
        financial: null,
        enhancedFinancial: null,
        latestSubscription: null,
        listing: null,
      };

      const result = service['calculateFundamentals'](data);

      // Issue size > 1000 Cr = 0.5; no placeholder points (OD-291)
      expect(result.score).toBeCloseTo(0.5, 2);
    });

    it('should award partial points for medium issue size', () => {
      const mediumIPO = {
        ...mockIPOData,
        // F-95: stored in RUPEES, like every real row. Rs300 Cr.
        issueSize: 3_000_000_000,
      };

      const data = {
        ipo: mediumIPO,
        financial: null,
        enhancedFinancial: null,
        latestSubscription: null,
        listing: null,
      };

      const result = service['calculateFundamentals'](data);

      // Issue size 300 Cr = 0.3
      expect(result.score).toBeCloseTo(0.3, 2);
    });
  });

  /**
   * F-95 (item 11 / OD-20). The two tests above feed `issueSize: 2500` and call
   * it "Rs2500 Cr" — but `ipos.issue_size` is stored in RUPEES, and that is what
   * production passes in. So the thresholds (1000 / 500 / 100) are crore numbers
   * being compared against a rupee value, and every real IPO clears the top one.
   *
   * Measured on staging 2026-09-21: 314 of 366 rows hold a rupee-shaped value
   * (>= 1e7); the smallest genuine IPO in the table is Rs1.48 Cr = 14,797,000
   * rupees, which is 14,797x the "> 1000" threshold. The component is therefore
   * constant for every IPO on the site and contributes nothing to ranking.
   *
   * The tests did not catch it because they encode the same wrong unit as the
   * code. These ones use the values the database actually holds.
   */
  describe('F-95: issue-size thresholds are crore, the column is rupees', () => {
    const scoreFor = (issueSize: number) =>
      service['calculateFundamentals']({
        ipo: { ...mockIPOData, issueSize },
        financial: null,
        enhancedFinancial: null,
        latestSubscription: null,
        listing: null,
      }).score;

    it('separates a large IPO from a small one when both are stored in rupees', () => {
      // NSE, the largest on staging: Rs26,579.64 Cr. Full 0.5.
      const large = scoreFor(265_796_400_000);
      // PIYUSH, among the smallest genuine rows: Rs0.70 Cr. Bottom band 0.2.
      const small = scoreFor(7_007_320);

      expect(large).toBeCloseTo(0.5, 2);
      expect(small).toBeCloseTo(0.2, 2);
      // The point of the whole component: these must not be equal.
      expect(large).toBeGreaterThan(small);
    });

    it('places a mid-sized IPO in the middle band, not the top', () => {
      // Hero Motors: Rs1,000 Cr exactly = 10,000,000,000 rupees. Not "> 1000 Cr",
      // so it takes the 500-1000 band: 0.4.
      expect(scoreFor(10_000_000_000)).toBeCloseTo(0.4, 2);
    });

    it('a Rs300 Cr issue scores the third band when passed in rupees', () => {
      // The "medium" case above, in the unit production actually uses.
      expect(scoreFor(3_000_000_000)).toBeCloseTo(0.3, 2);
    });
  });

  describe('Overall Score Calculation', () => {
    it('should calculate exceptional score (9.0-10.0)', async () => {
      // Mock database to return exceptional data
      const mockDb = {
        select: vi.fn().mockReturnThis(),
        from: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        orderBy: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValue([mockIPOData]),
      };

      // Create service with mocked DB
      const testService = new IPOScoringService(mockDb as any);

      // Mock fetchIPOData to return exceptional data
      testService['fetchBundles'] = vi.fn(async () => new Map([['test-ipo-id', {
        ipo: mockIPOData,
        financial: mockFinancialData,
        enhancedFinancial: {
          ...mockEnhancedFinancial,
          pbRatio: 2.5, // Excellent P/B
        },
        latestSubscription: {
          ...mockSubscription,
          totalSubscription: 120, // Exceptional subscription
          qibSubscription: 60,
        },
        listing: {
          ...mockListingPerformance,
          listingGainPercent: 55, // 55% listing gain
        },
      } as never]]));

      const score = await testService.calculateScore('test-ipo-id');

      expect(score.total).toBeGreaterThanOrEqual(8.5); // Should be near exceptional
      expect(score.confidence).toBeGreaterThan(90);
    });

    it('should calculate poor score (0-2.9)', async () => {
      const mockDb = {
        select: vi.fn().mockReturnThis(),
        from: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        orderBy: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValue([mockIPOData]),
      };

      const testService = new IPOScoringService(mockDb as any);

      // Mock fetchIPOData to return poor data
      testService['fetchBundles'] = vi.fn(async () => new Map([['test-ipo-id', {
        ipo: mockIPOData,
        financial: {
          ...mockFinancialData,
          revenueFy2024: 900,    // Negative growth
          profitFy2024: 30,      // Low profitability
          roe: 5,                // Low ROE
          peRatio: 50,           // Expensive P/E
        },
        enhancedFinancial: null,
        latestSubscription: {
          ...mockSubscription,
          totalSubscription: 3,  // Weak subscription
          qibSubscription: 2,
        },
        listing: {
          ...mockListingPerformance,
          listingGainPercent: -10, // Negative listing
        },
      } as never]]));

      const score = await testService.calculateScore('test-ipo-id');

      expect(score.total).toBeLessThan(3.0);
    });
  });

  describe('Confidence Calculation', () => {
    it('should return high confidence with complete data', () => {
      const data = {
        ipo: mockIPOData,
        financial: mockFinancialData,
        enhancedFinancial: mockEnhancedFinancial,
        latestSubscription: mockSubscription,
        listing: mockListingPerformance,
      };

      const confidence = service['calculateConfidence'](data);

      expect(confidence).toBeGreaterThan(90);
    });

    it('should return low confidence with incomplete data', () => {
      const data = {
        ipo: mockIPOData,
        financial: null,
        enhancedFinancial: null,
        latestSubscription: null,
        listing: null,
      };

      const confidence = service['calculateConfidence'](data);

      expect(confidence).toBeLessThan(20);
    });
  });
});
