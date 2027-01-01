/**
 * SME Prospectus Service
 *
 * Service layer for fetching SME IPO prospectus documents (DRHP and RHP).
 * Story 9.12: SME IPO Prospectus PDF Download Page
 */

import {
  getProspectusPage,
  type ProspectusFilters,
  type ProspectusIpoRow,
  type ProspectusPage,
} from './prospectus-ipo-page';

export type { ProspectusFilters };
export type SMEProspectusData = ProspectusIpoRow;

export type ProspectusResponse = ProspectusPage;

export async function getSMEProspectusDocuments(
  filters?: ProspectusFilters
): Promise<ProspectusResponse> {
  try {
    return await getProspectusPage('SME', filters);
  } catch (error) {
    console.error('Error fetching sme prospectus documents:', error);
    // Graceful error handling - return empty response
    return {
      data: [],
      total: 0,
      page: 1,
      limit: 50,
      hasMore: false,
    };
  }
}
