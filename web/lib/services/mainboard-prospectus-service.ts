/**
 * Mainboard Prospectus Service
 *
 * Service layer for fetching Mainboard IPO prospectus documents (DRHP and RHP).
 * Story 9.8a: Mainboard IPO Prospectus PDF Download Page
 */

import {
  getProspectusPage,
  type ProspectusFilters,
  type ProspectusIpoRow,
  type ProspectusPage,
} from './prospectus-ipo-page';

export type { ProspectusFilters };
export type MainboardProspectusData = ProspectusIpoRow;

export interface ProspectusResponse extends ProspectusPage {
  /**
   * T-310 (P2): how many of the returned rows actually have at least one
   * document, so the UI can say honestly "documents available for X of Y"
   * instead of rendering a page of "Not Available" cells with no context.
   */
  documentsAvailableCount: number;
}

export async function getMainboardProspectusDocuments(
  filters?: ProspectusFilters
): Promise<ProspectusResponse> {
  try {
    const result = await getProspectusPage('MAINBOARD', filters);
    return {
      ...result,
      documentsAvailableCount: result.data.filter((row) => row.drhpDocument || row.rhpDocument).length,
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
