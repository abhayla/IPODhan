/**
 * Lot Calculator API Endpoint
 *
 * Provides IPO data for lot size calculations
 * Returns list of active IPOs with pricing and lot size information
 *
 * @route GET /api/tools/lot-calculator
 * @query search - Optional search term to filter IPOs
 */

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { ipos } from '@/lib/db';
import { eq, or, ilike, desc, and } from 'drizzle-orm';
import { publicIpoVisible } from '@/lib/repositories/public-ipo-visibility';
import { getRedisClient } from '@/lib/cache/redis-client';
import { RegulatoryLimitsRepository } from '@ipodhan/shared/repositories/regulatory-limits-repository';
import { individualCategory, retailMinLots, type IndividualCategory } from '@ipodhan/shared/utils/retail-min-lots';
import { readerStatus } from '@/lib/utils/reader-status';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { apiErrorResponse } from '@/lib/errors/api-error-response';

// ==================== TYPES ====================

interface LotCalculatorIPO {
  id: string;
  companyName: string;
  slug: string;
  segment: 'MAINBOARD' | 'SME' | null; // Nullable for RIGHTS/InvITs/REITs
  offeringType: string;
  status: string;
  priceRangeMin: number | null;
  priceRangeMax: number | null;
  lotSize: number | null;
  openDate: string | null;
  closeDate: string | null;
  /** Lots in the smallest retail application; null = not verified. */
  minRetailLots: number | null;
  applicationCategory: IndividualCategory;
}

interface LotCalculatorResponse {
  ipos: LotCalculatorIPO[];
  count: number;
}

// ==================== GET HANDLER ====================

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const search = searchParams.get('search');

    // Build query to fetch IPOs with lot size information
    let query = db
      .select({
        id: ipos.id,
        companyName: ipos.companyName,
        slug: ipos.slug,
        segment: ipos.segment,
        offeringType: ipos.offeringType,
        status: ipos.status,
        priceRangeMin: ipos.priceRangeMin,
        priceRangeMax: ipos.priceRangeMax,
        lotSize: ipos.lotSize,
        openDate: ipos.openDate,
        closeDate: ipos.closeDate,
      })
      .from(ipos)
      .$dynamic();

    // Apply search filter if provided
    if (search && search.trim() !== '') {
      query = query.where(
        and(
          or(
            ilike(ipos.companyName, `%${search}%`),
            ilike(ipos.slug, `%${search}%`)
          ),
          publicIpoVisible()
        )
      );
    } else {
      // If no search, only return active IPOs (OPEN, UPCOMING, CLOSED)
      query = query.where(
        and(
          or(
            eq(ipos.status, 'OPEN'),
            eq(ipos.status, 'UPCOMING'),
            eq(ipos.status, 'CLOSED')
          ),
          publicIpoVisible()
        )
      );
    }

    // Order by status priority and close date
    const results = await query
      .orderBy(desc(ipos.closeDate))
      .limit(100);

    // Empty on a failed read: SME rows then carry null (not confirmed), never 1 lot.
    const limitRows = await new RegulatoryLimitsRepository(db, getRedisClient())
      .listByRule('min_application')
      .catch(() => []);
    const today = istDayIso(new Date());

    // Filter out IPOs with missing critical data
    const validIPOs: LotCalculatorIPO[] = results
      .filter(
        (ipo) =>
          ipo.priceRangeMax !== null &&
          ipo.lotSize !== null &&
          ipo.lotSize > 0
      )
      .map((ipo) => ({
        ...ipo,
        status: readerStatus(ipo.status, ipo.closeDate, Date.now()),
        minRetailLots: retailMinLots(limitRows, ipo.segment, ipo.openDate ?? today),
        applicationCategory: individualCategory(limitRows, ipo.segment, ipo.openDate ?? today),
      }));

    const response: LotCalculatorResponse = {
      ipos: validIPOs,
      count: validIPOs.length,
    };

    return NextResponse.json(response, {
      status: 200,
      headers: {
        'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600', // 5 min cache
      },
    });
  } catch (error) {
    return apiErrorResponse(error, '/api/tools/lot-calculator');
  }
}
