/**
 * GET /api/ipos/[slug]/financials API Route
 *
 * Returns detailed financial metrics for an IPO
 *
 * @route GET /api/ipos/[slug]/financials
 * @param {string} slug - IPO URL slug
 * @returns {FinancialDataResponse} Financial data including revenue, profit, ratios
 */

import { statementsOf } from '@/lib/services/financial-statements-read';
import { figureEvidenceOf } from '@/lib/services/final-figures-read';
import { gateFinancialData, gateStatements } from '@ipodhan/shared/utils/final-figures';
import { readTimeValuationFor, withReadTimeValuation } from '@/lib/services/read-time-valuation';
import { printableFinancials } from '@/lib/ipo-detail/document-financials';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { getRedisClient } from '@/lib/cache/redis-client';
import { IPORepository } from '@/lib/repositories/ipo-repository';
import { FinancialDataRepository } from '@/lib/repositories/financial-data-repository';
import { logger } from '@/lib/logger';
import { FieldSourcesRepository } from '@/lib/repositories/field-sources-repository';
import { readHoldingProvenance, withPromoterHoldingBasis } from '@/lib/ipo-detail/promoter-holding-basis';
import { hideNotApplicableRows } from '@/lib/ipo-field-applicability';

/**
 * Generate unique request ID for tracing
 */
function generateRequestId(): string {
  return `req_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
}

/**
 * Create standardized error response
 */
function createErrorResponse(
  code: string,
  message: string,
  requestId: string,
  status: number
): NextResponse {
  return NextResponse.json(
    {
      error: {
        code,
        message,
        timestamp: new Date().toISOString(),
        requestId,
      },
    },
    { status }
  );
}

/**
 * GET /api/ipos/[slug]/financials - Fetch IPO financial data
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const requestId = generateRequestId();
  const startTime = Date.now();

  const requestLogger = logger.child({ requestId });

  try {
    const { slug } = await context.params;

    requestLogger.info({ slug }, 'Processing IPO financials request');

    // Validate slug
    if (!slug || typeof slug !== 'string') {
      return createErrorResponse(
        'VALIDATION_ERROR',
        'Invalid or missing slug parameter',
        requestId,
        400
      );
    }

    // Initialize Redis client with fallback
    let redis;
    try {
      redis = getRedisClient();
    } catch {
      requestLogger.warn('Redis unavailable - continuing without cache');
      redis = {
        get: async () => null,
        set: async () => 'OK',
        del: async () => 1,
        flushdb: async () => 'OK',
      } as any;
    }

    const ipoRepository = new IPORepository(db, redis);
    const financialRepository = new FinancialDataRepository(db, redis);

    // First, find the IPO by slug to get the ID
    const ipo = await ipoRepository.findBySlug(slug);

    if (!ipo) {
      requestLogger.warn({ slug }, 'IPO not found');
      return createErrorResponse(
        'NOT_FOUND',
        `IPO with slug '${slug}' not found`,
        requestId,
        404
      );
    }

    // Fetch financial data
    // §9.2 item 18 / §1.11: a field the IPO's type makes not applicable never reaches a reader.
    const financialData = hideNotApplicableRows(ipo, 'financial_data', await financialRepository.findByIPO(ipo.id));

    if (!financialData) {
      requestLogger.warn({ slug, ipoId: ipo.id }, 'Financial data not found');
      return createErrorResponse(
        'NOT_FOUND',
        `Financial data not found for IPO '${slug}'`,
        requestId,
        404
      );
    }

    const evidence = await figureEvidenceOf(ipo);

    const duration = Date.now() - startTime;
    requestLogger.info(
      {
        duration,
        slug,
        ipoId: ipo.id,
        hasRevenue: !!financialData.revenueFy2024,
        hasProfit: !!financialData.profitFy2024,
      },
      'Financial data fetched successfully'
    );

    const statements = gateStatements(
      ipo,
      hideNotApplicableRows(ipo, 'financial_statements', await statementsOf(ipo.id, evidence.adminHeld)),
      evidence
    );

    // Shared caches (CDN) hold the answer 5 minutes, so a corrected value is not kept there for days
    return NextResponse.json(
      {
        success: true,
        data: withReadTimeValuation(
          withPromoterHoldingBasis(
            printableFinancials(gateFinancialData(ipo, financialData, evidence), statements, ipo.priceRangeMax),
            await readHoldingProvenance(
              () => new FieldSourcesRepository(db, redis).findByTable(ipo.id, 'financial_data'),
              { ipoId: ipo.id, slug },
              requestLogger
            )
          ),
          await readTimeValuationFor(ipo)
        ),
        metadata: {
          ipoId: ipo.id,
          companyName: ipo.companyName,
          lastUpdated: new Date().toISOString(),
        },
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
          'CDN-Cache-Control': 'public, s-maxage=300',
        },
      }
    );
  } catch (error) {
    const duration = Date.now() - startTime;
    requestLogger.error(
      {
        error: error instanceof Error ? error.message : 'Unknown error',
        stack: error instanceof Error ? error.stack : undefined,
        duration,
      },
      'Failed to fetch financial data'
    );

    return createErrorResponse(
      'INTERNAL_ERROR',
      'Failed to fetch financial data',
      requestId,
      500
    );
  }
}
