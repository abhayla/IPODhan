/**
 * IPO Score API Endpoint
 *
 * GET /api/ipos/[slug]/score
 *
 * Returns the score worked out from the inputs stored now, or `score: null` when one is missing
 * or out of date. No verdict, rating word or advice (OD-280). Writes nothing.
 * - Total score (0-10)
 * - Component breakdown (Financial, Valuation, Subscription, Market, Fundamentals)
 * - Confidence score based on data completeness
 *
 * @route GET /api/ipos/:slug/score
 */

import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { loadCurrentScore } from '@/lib/services/ipo-current-score';
import { ipos } from '@/lib/db';
import { eq, and } from 'drizzle-orm';
import { publicIpoVisible } from '@/lib/repositories/public-ipo-visibility';
import { apiErrorResponse } from '@/lib/errors/api-error-response';
import { PUBLIC_IPO_COLUMNS } from '@/lib/db/public-ipo-columns';
import { SCORE_ALGORITHM_VERSION } from '@/lib/services/score-algorithm-version';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const startTime = Date.now();

  try {
    const { slug } = await context.params;

    if (!slug) {
      return NextResponse.json(
        { error: 'IPO slug is required' },
        { status: 400 }
      );
    }

    const db = await getDb();

    // Get IPO by slug
    const [ipo] = await db
      .select(PUBLIC_IPO_COLUMNS)
      .from(ipos)
      .where(and(eq(ipos.slug, slug), publicIpoVisible()))
      .limit(1);

    if (!ipo) {
      return NextResponse.json(
        {
          error: 'IPO not found',
          message: `No IPO found with slug: ${slug}`,
        },
        { status: 404 }
      );
    }

    // Worked out from the inputs stored now; a public read writes nothing.
    const result = await loadCurrentScore(db, ipo.id);
    const score = result?.components;

    const executionTime = Date.now() - startTime;

    return NextResponse.json(
      {
        success: true,
        data: {
          ipoId: ipo.id,
          companyName: ipo.companyName,
          slug: ipo.slug,
          status: ipo.status,
          // null = not available yet: an input is missing or out of date (OD-280).
          score: score && {
            total: score.total,
            confidence: score.confidence,
            components: {
              financialStrength: {
                score: score.financialStrength,
                maxScore: 3,
                percentage: Math.round((score.financialStrength / 3) * 100),
                breakdown: {
                  revenueGrowth: score.breakdown.revenueGrowth,
                  profitability: score.breakdown.profitability,
                  roe: score.breakdown.roe,
                },
              },
              valuation: {
                score: score.valuation,
                maxScore: 2,
                percentage: Math.round((score.valuation / 2) * 100),
                breakdown: {
                  peValuation: score.breakdown.peValuation,
                  priceToBook: score.breakdown.priceToBook,
                },
              },
              subscriptionDemand: {
                score: score.subscriptionDemand,
                maxScore: 2,
                percentage: Math.round((score.subscriptionDemand / 2) * 100),
                breakdown: {
                  overallSubscription: score.breakdown.overallSubscription,
                  qibSubscription: score.breakdown.qibSubscription,
                },
              },
              marketPerformance: {
                score: score.marketPerformance,
                maxScore: 2,
                percentage: Math.round((score.marketPerformance / 2) * 100),
                breakdown: {
                            listingGains: score.breakdown.listingGains,
                },
              },
              fundamentals: {
                score: score.fundamentals,
                maxScore: 1,
                percentage: Math.round((score.fundamentals / 1) * 100),
                breakdown: {
                  issueSize: score.breakdown.issueSize,
                  companyAge: score.breakdown.companyAge,
                },
              },
            },
          },
          missingInputs: result?.missing ?? [],
          metadata: {
            executionTime: `${executionTime}ms`,
            timestamp: new Date().toISOString(),
            algorithmVersion: SCORE_ALGORITHM_VERSION,
          },
        },
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'public, s-maxage=900',
        },
      }
    );
  } catch (error) {
    return apiErrorResponse(error, '/api/ipos/[slug]/score');
  }
}
