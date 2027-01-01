/**
 * GET /api/ipos/[slug] API Route
 *
 * Returns detailed IPO information including all relationships
 *
 * @route GET /api/ipos/[slug]
 * @param {string} slug - IPO URL slug
 * @returns {IPODetailResponse} Comprehensive IPO data with relationships
 */

import { publicSourceCode } from '@/lib/services/provenance-field-groups';
import { shownPrintedNetOffer } from '@/lib/ipo-detail/derived-fields';
import { loadBlankReasons } from '@/lib/services/blank-reasons-read';
import { servedListingDay } from '@ipodhan/shared/utils/listing-day';
import { withServedQuotes } from '@ipodhan/shared/utils/current-quote';
import { hideNotApplicableRows } from '@/lib/ipo-field-applicability';
import { statementsOf } from '@/lib/services/financial-statements-read';
import { withProvenReturns } from '@ipodhan/shared/utils/stated-returns';
import { FinancialStatementsRepository } from '@ipodhan/shared/repositories/financial-statements-repository';
import { figureEvidenceOf } from '@/lib/services/final-figures-read';
import { gateFinancialData, gateStatements } from '@ipodhan/shared/utils/final-figures';
import { readTimeValuationFor, withReadTimeValuation } from '@/lib/services/read-time-valuation';
import { printableFinancials } from '@/lib/ipo-detail/document-financials';
import { readHoldingProvenance, withPromoterHoldingBasis } from '@/lib/ipo-detail/promoter-holding-basis';
import { FieldSourcesRepository } from '@/lib/repositories/field-sources-repository';
import { NextRequest, NextResponse } from 'next/server';
// TEMPORARILY DISABLED: Sentry causing module loading errors
// import * as Sentry from '@sentry/nextjs';
import { db } from '@/lib/db/index';
import { getRedisClient } from '@/lib/cache/redis-client';
import { IPORepository } from '@/lib/repositories/ipo-repository';
import { EntityNotFoundError, DatabaseError } from '@/lib/errors/repository-errors';
import { logger } from '@/lib/logger';
import type { IPODetailResponse } from '@/lib/db/types';
import { readHeavyRateLimiter } from '@/lib/middleware/rate-limiter';
import { SEARCH_CONFIG, SLUG_FALLBACK_MIN_SIMILARITY } from '@/lib/config/search';
import { loadListingNotConfirmedIds, markListingNotConfirmed } from '@/lib/services/listing-not-confirmed-rows';

// ==================== HELPER FUNCTIONS ====================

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
  status: number,
  details?: unknown
): NextResponse {
  return NextResponse.json(
    {
      error: {
        code,
        message,
        details,
        timestamp: new Date().toISOString(),
        requestId,
      },
    },
    { status }
  );
}

// ==================== API ROUTE HANDLER ====================

/**
 * GET /api/ipos/[slug] - Fetch IPO details with all relationships
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  // Apply rate limiting
  const rateLimitResponse = await readHeavyRateLimiter(request);
  if (rateLimitResponse) {
    return rateLimitResponse;
  }

  const requestId = generateRequestId();
  const startTime = Date.now();

  // Create request-scoped logger
  const requestLogger = logger.child({ requestId });

  try {
    const { slug } = await context.params;

    requestLogger.info({ slug }, 'Processing IPO detail request');

    // Validate slug
    if (!slug || typeof slug !== 'string') {
      return createErrorResponse(
        'VALIDATION_ERROR',
        'Invalid or missing slug parameter',
        requestId,
        400
      );
    }

    // Initialize repository with optional Redis
    let redis;
    try {
      redis = getRedisClient();
    } catch {
      requestLogger.warn('Redis unavailable - continuing without cache');
      // Create a mock Redis client for repositories
      redis = {
        get: async () => null,
        set: async () => 'OK',
        del: async () => 1,
        flushdb: async () => 'OK',
      } as any;
    }

    const ipoRepository = new IPORepository(db, redis);

    // ISS-027: Try exact match first, fallback to fuzzy if enabled
    const ipoWithRelations = await ipoRepository.findBySlugWithFallback(slug, {
      enableFuzzy: SEARCH_CONFIG.fallback.enabled,
      similarityThreshold: SLUG_FALLBACK_MIN_SIMILARITY, // #350 round 2: NOT SEARCH_CONFIG.fuzzyMatch.similarityThreshold (that's /api/search's raw Fuse threshold, opposite scale)
    });

    if (!ipoWithRelations) {
      // ISS-027: Provide helpful suggestions when IPO not found
      if (SEARCH_CONFIG.suggestions.enabled) {
        try {
          const suggestions = await ipoRepository.searchByName(
            slug.replace(/-/g, ' '),
            {
              limit: SEARCH_CONFIG.suggestions.maxSuggestions,
              threshold: SEARCH_CONFIG.suggestions.minSimilarity,
            }
          );

          requestLogger.warn(
            { slug, suggestionCount: suggestions.length },
            'IPO not found, returning suggestions'
          );

          return createErrorResponse(
            'NOT_FOUND',
            `No IPO found with slug '${slug}'`,
            requestId,
            404,
            {
              suggestions: suggestions.map(s => ({
                companyName: s.ipo.companyName,
                slug: s.ipo.slug,
                similarity: s.similarity,
                status: s.ipo.status,
                openDate: s.ipo.openDate,
                closeDate: s.ipo.closeDate,
              })),
            }
          );
        } catch (suggestionError) {
          // If suggestion generation fails, just return basic 404
          requestLogger.error(
            { slug, error: suggestionError },
            'Failed to generate suggestions'
          );
        }
      }

      requestLogger.warn({ slug }, 'IPO not found');
      return createErrorResponse(
        'NOT_FOUND',
        `IPO with slug '${slug}' not found`,
        requestId,
        404
      );
    }

    // Transform to API response format
    // Extract IPO data without relations for the ipo field
    const { financialData: _, ipoFinancials: __, ipoDetails: ___, documents: ____, subscriptions: _____, listingPerformance: _______, peerCompanies: ________, registrarRelation, ipoScore: _________, anchorInvestor: __________, ...ipoData } = ipoWithRelations;

    const [shownIpo] = markListingNotConfirmed([ipoData], await loadListingNotConfirmedIds(db));
    const evidence = await figureEvidenceOf(ipoWithRelations);
    const statements = gateStatements(
      ipoWithRelations,
      hideNotApplicableRows(ipoWithRelations, 'financial_statements', await statementsOf(ipoWithRelations.id, evidence.adminHeld)),
      evidence
    );
    const valuation = await readTimeValuationFor(ipoWithRelations);
    const financialData = withReadTimeValuation(
        withPromoterHoldingBasis(
          printableFinancials(
            gateFinancialData(ipoWithRelations, ipoWithRelations.financialData ?? null, evidence),
            statements,
            ipoWithRelations.priceRangeMax
          ),
          await readHoldingProvenance(
            () => new FieldSourcesRepository(db, redis).findByTable(ipoWithRelations.id, 'financial_data'),
            { ipoId: ipoWithRelations.id },
            requestLogger
          )
        ),
        valuation
      );
    const response: IPODetailResponse = {
      ipo: {
        ...shownIpo,
        registrarRelation,
      },
      // The figures behind the computed valuation tiles (already printed in the page's statement table), so the
      // daily check can recompute them.
      valuationFigures: statements.map(({ fiscalYear, basis, periodEnd, unit, pat, nav, epsDiluted }) => ({
        fiscalYear, basis, periodEnd, unit, pat, nav, epsDiluted,
      })),
      financialData,
      // OD-312: a reason code for every field with no value; UNCONFIRMED counts as our failure.
      blankReasons: await loadBlankReasons(ipoWithRelations, {
        financialData,
        listingNotConfirmed: (shownIpo as { listingNotConfirmed?: boolean }).listingNotConfirmed,
        priceToBook: valuation.priceToBook,
        // An unproven ROE is blank on the page, so it is blank here too.
        statements: withProvenReturns(
          statements,
          await new FinancialStatementsRepository(db, redis).listReturnProofs(ipoWithRelations.id).catch(() => []),
          evidence.adminHeld
        ),
      }),
      ipoFinancials: ipoWithRelations.ipoFinancials ?? null, // Story 4.10
      // The printed net offer is withheld here exactly as on the page.
      ipoDetails: ipoWithRelations.ipoDetails
        ? {
            ...ipoWithRelations.ipoDetails,
            netOfferShares: shownPrintedNetOffer({
              stored: ipoWithRelations.ipoDetails.netOfferShares,
              documents: ipoWithRelations.documents,
            }),
          }
        : null, // Story 4.11
      documents: ipoWithRelations.documents || [],
      subscriptions: ipoWithRelations.subscriptions || [],
      listingPerformance: withServedQuotes(servedListingDay(ipoWithRelations.listingPerformance ?? null), new Date(), ipoWithRelations.listingDate),
      // Requirement 10.1: the public API names no third-party site.
      peerCompanies: (ipoWithRelations.peerCompanies || []).map((p) => ({ ...p, dataSource: publicSourceCode(p.dataSource) })),
      peers: [],
      ipoScore: ipoWithRelations.ipoScore ?? null, // Story 4.7
      anchorInvestor: ipoWithRelations.anchorInvestor ?? null, // Story 11.10
      metadata: {
        lastUpdated: new Date().toISOString(),
      },
    };

    // Log successful response
    const duration = Date.now() - startTime;
    requestLogger.info(
      {
        duration,
        slug,
        status: ipoWithRelations.status,
        hasFinancials: !!ipoWithRelations.financialData,
        hasEnhancedFinancials: !!ipoWithRelations.ipoFinancials, // Story 4.10
        hasIssueDetails: !!ipoWithRelations.ipoDetails, // Story 4.11
        subscriptionCount: ipoWithRelations.subscriptions?.length || 0,
      },
      'IPO details fetched successfully'
    );

    // Return response with cache headers
    // Story 8.3: Performance Optimization - AC#2
    // s-maxage=300 (5min cache), stale-while-revalidate=600 (serve stale for 10min)
    return NextResponse.json(response, {
      status: 200,
      headers: {
        'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
        'CDN-Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
      },
    });
  } catch (error) {
    // Log error with context
    const duration = Date.now() - startTime;
    requestLogger.error(
      {
        error: error instanceof Error ? error.message : 'Unknown error',
        stack: error instanceof Error ? error.stack : undefined,
        duration,
      },
      'Failed to fetch IPO details'
    );

    // Handle specific errors
    if (error instanceof EntityNotFoundError) {
      return createErrorResponse(
        'NOT_FOUND',
        error.message,
        requestId,
        404
      );
    }

    if (error instanceof DatabaseError) {
      // TEMPORARILY DISABLED: Sentry causing module loading errors
      // Report to Sentry in production
      // if (process.env.NODE_ENV === 'production') {
      //   Sentry.captureException(error, {
      //     tags: {
      //       errorType: 'DatabaseError',
      //       requestId,
      //     },
      //     contexts: {
      //       api: {
      //         route: '/api/ipos/[slug]',
      //         method: 'GET',
      //         duration,
      //       },
      //     },
      //   });
      // }

      return createErrorResponse(
        'DATABASE_ERROR',
        'Failed to fetch IPO details',
        requestId,
        500
      );
    }

    // Handle unknown errors
    // TEMPORARILY DISABLED: Sentry causing module loading errors
    // if (process.env.NODE_ENV === 'production') {
    //   Sentry.captureException(error, {
    //     tags: {
    //       errorType: 'UnknownError',
    //       requestId,
    //     },
    //     contexts: {
    //       api: {
    //         route: '/api/ipos/[slug]',
    //         method: 'GET',
    //         duration,
    //       },
    //     },
    //   });
    // }

    return createErrorResponse(
      'INTERNAL_ERROR',
      'An unexpected error occurred',
      requestId,
      500,
      process.env.NODE_ENV === 'development'
        ? { error: error instanceof Error ? error.message : String(error) }
        : undefined
    );
  }
}