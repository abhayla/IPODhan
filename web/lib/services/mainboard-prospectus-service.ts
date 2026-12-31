/**
 * Mainboard Prospectus Service
 *
 * Service layer for fetching Mainboard IPO prospectus documents (DRHP and RHP).
 * Handles data fetching, filtering, pagination, and caching.
 *
 * Story 9.8a: Mainboard IPO Prospectus PDF Download Page
 */

import { db } from '@/lib/db';
import { ipos, documents } from '@/lib/db';
import { eq, and, ilike, sql, inArray } from 'drizzle-orm';
import { publicDocuments, publicDocumentTitle } from '@/lib/db/public-documents';
import { publicIpoVisible } from '@/lib/repositories/public-ipo-visibility';
import { REAL_IPO_OFFERING_TYPES } from '@ipodhan/shared/utils/offering-type';

// ==================== TYPES ====================

export interface ProspectusFilters {
  companyName?: string;
  exchange?: 'All' | 'BSE' | 'NSE' | 'Both';
  page?: number;
  limit?: number;
}

export interface MainboardProspectusData {
  ipo: {
    id: string;
    companyName: string;
    slug: string;
    segment: 'MAINBOARD' | 'SME' | null;
    offeringType: string;
    listingExchanges: ('NSE' | 'BSE')[] | null;
  };
  drhpDocument: {
    id: string;
    title: string;
    url: string;
    fileSize: number | null;
    uploadedAt: Date;
  } | null;
  rhpDocument: {
    id: string;
    title: string;
    url: string;
    fileSize: number | null;
    uploadedAt: Date;
  } | null;
}

export interface ProspectusResponse {
  data: MainboardProspectusData[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  /**
   * T-310 (P2): how many of the returned rows actually have at least one
   * document, so the UI can say honestly "documents available for X of Y"
   * instead of rendering a page of "Not Available" cells with no context.
   */
  documentsAvailableCount: number;
}

// ==================== SERVICE FUNCTIONS ====================

/**
 * Fetch Mainboard IPO prospectus documents with filtering and pagination
 *
 * @param filters - Filter options (companyName, exchange, page, limit)
 * @returns Promise<ProspectusResponse> - Paginated prospectus data
 */
export async function getMainboardProspectusDocuments(
  filters?: ProspectusFilters
): Promise<ProspectusResponse> {
  try {
    // Parse filters with defaults
    const page = filters?.page || 1;
    const limit = filters?.limit || 50;
    const skip = (page - 1) * limit;
    const companyName = filters?.companyName?.trim() || '';
    const exchange = filters?.exchange || 'All';

    // Build WHERE conditions
    // T-310 (P2): segment alone lets non-IPO offerings (OFS, TENDER, ...) with
    // segment='MAINBOARD' leak into a page titled "Mainboard IPO Prospectus" —
    // the same offeringType gate the mainboard listing uses (REAL_IPO_OFFERING_TYPES,
    // the shared SSOT predicate) is required here too.
    const conditions = [
      eq(ipos.segment, 'MAINBOARD'),
      inArray(ipos.offeringType, [...REAL_IPO_OFFERING_TYPES]),
      publicIpoVisible(), // §9.2 item 23
    ];

    // Add company name filter (case-insensitive partial match)
    if (companyName) {
      conditions.push(ilike(ipos.companyName, `%${companyName}%`));
    }

    // Add exchange filter
    if (exchange !== 'All') {
      if (exchange === 'Both') {
        // Containment ignores order. One test only: an OR here would sit unbracketed inside and()
        // and skip the offering type, segment and hidden-row gates above.
        conditions.push(sql`${ipos.listingExchanges}::jsonb @> '["NSE","BSE"]'::jsonb`);
      } else {
        // Single exchange: listingExchanges contains specified exchange
        conditions.push(
          sql`${ipos.listingExchanges}::jsonb @> ${JSON.stringify([exchange])}::jsonb`
        );
      }
    }

    // Fetch IPOs with documents
    const iposWithDocuments = await db
      .select({
        ipo: {
          id: ipos.id,
          companyName: ipos.companyName,
          slug: ipos.slug,
          segment: ipos.segment,
          offeringType: ipos.offeringType,
          listingExchanges: ipos.listingExchanges,
        },
        document: {
          id: documents.id,
          type: documents.type,
          title: documents.title,
          url: documents.url,
          fileSize: documents.fileSize,
          uploadedAt: documents.uploadedAt,
        },
      })
      .from(ipos)
      .leftJoin(documents, eq(ipos.id, documents.ipoId))
      .where(and(...conditions))
      .orderBy(ipos.companyName)
      .limit(limit + 1) // Fetch one extra to determine hasMore
      .offset(skip);

    // Group documents by IPO
    const ipoMap = new Map<string, MainboardProspectusData>();

    for (const row of iposWithDocuments) {
      if (!ipoMap.has(row.ipo.id)) {
        ipoMap.set(row.ipo.id, {
          ipo: row.ipo,
          drhpDocument: null,
          rhpDocument: null,
        });
      }

      const prospectusData = ipoMap.get(row.ipo.id)!;

      // Assign DRHP or RHP document
      // A document hosted on a third-party IPO site is not offered to a reader.
      if (row.document && publicDocuments([row.document]).length > 0) {
        if (row.document.type === 'DRHP') {
          prospectusData.drhpDocument = {
            id: row.document.id,
            title: publicDocumentTitle(row.document.title),
            url: row.document.url,
            fileSize: row.document.fileSize,
            uploadedAt: row.document.uploadedAt,
          };
        } else if (row.document.type === 'RHP') {
          prospectusData.rhpDocument = {
            id: row.document.id,
            title: publicDocumentTitle(row.document.title),
            url: row.document.url,
            fileSize: row.document.fileSize,
            uploadedAt: row.document.uploadedAt,
          };
        }
      }
    }

    // Convert map to array
    const prospectusArray = Array.from(ipoMap.values());

    // Determine if more pages exist
    const hasMore = prospectusArray.length > limit;
    const paginatedData = hasMore ? prospectusArray.slice(0, limit) : prospectusArray;

    // Get total count (approximate - can be improved with separate count query)
    const total = hasMore ? (page * limit) + 1 : (page - 1) * limit + prospectusArray.length;

    const documentsAvailableCount = paginatedData.filter(
      (row) => row.drhpDocument || row.rhpDocument
    ).length;

    return {
      data: paginatedData,
      total,
      page,
      limit,
      hasMore,
      documentsAvailableCount,
    };
  } catch (error) {
    console.error('Error fetching mainboard prospectus documents:', error);
    // Graceful error handling - return empty response
    return {
      data: [],
      total: 0,
      page: 1,
      limit: 50,
      hasMore: false,
      documentsAvailableCount: 0,
    };
  }
}
