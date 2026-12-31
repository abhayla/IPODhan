/**
 * GET /api/ipos/[slug]/peers API Route
 *
 * Returns peer company comparison data for an IPO
 *
 * @route GET /api/ipos/[slug]/peers
 * @param {string} slug - IPO URL slug
 * @returns {PeerCompaniesResponse} Array of peer companies with financial metrics
 */

import { publicSourceCode } from '@/lib/services/provenance-field-groups';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { getRedisClient } from '@/lib/cache/redis-client';
import { IPORepository } from '@/lib/repositories/ipo-repository';
import { PeerCompanyRepository } from '@/lib/repositories/peer-company-repository';
import { logger } from '@/lib/logger';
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
 * GET /api/ipos/[slug]/peers - Fetch peer companies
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

    requestLogger.info({ slug }, 'Processing peer companies request');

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
    const peerRepository = new PeerCompanyRepository(db, redis);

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

    // Fetch peer companies
    // §9.2 item 18 / §1.11: a field the IPO's type makes not applicable never reaches a reader.
    const peers = hideNotApplicableRows(ipo, 'peer_companies', await peerRepository.findByIPO(ipo.id));

    const duration = Date.now() - startTime;
    requestLogger.info(
      {
        duration,
        slug,
        ipoId: ipo.id,
        peerCount: peers.length,
      },
      'Peer companies fetched successfully'
    );

    // Shared caches (CDN) hold the answer 5 minutes, so a corrected value is not kept there for days
    return NextResponse.json(
      {
        success: true,
        // Requirement 10.1: the public API names no third-party site.
      data: peers.map((p) => ({ ...p, dataSource: publicSourceCode(p.dataSource) })),
        metadata: {
          ipoId: ipo.id,
          companyName: ipo.companyName,
          totalPeers: peers.length,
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
      'Failed to fetch peer companies'
    );

    return createErrorResponse(
      'INTERNAL_ERROR',
      'Failed to fetch peer companies',
      requestId,
      500
    );
  }
}
