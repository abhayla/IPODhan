/**
 * OD-391 (B1): the issue size a final prospectus stored survives a later RHP read through the real
 * consolidator, which on its own ranks an RHP above the prospectus for this column.
 */
import { describe, it, expect, vi } from 'vitest';
import type { FieldSourcesRepository, DataConflictsRepository } from '@ipodhan/shared';

const { upsertIPOMock } = vi.hoisted(() => ({ upsertIPOMock: vi.fn() }));
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: upsertIPOMock }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../../src/config/feature-flags.js', () => ({
  FEATURE_FLAGS: {
    ENABLE_SOURCE_TRACKING: true, ENABLE_CONFLICT_DETECTION: true, ENABLE_DATA_CONSOLIDATION: true,
    SHADOW_MODE: false, DEBUG_DATA_FLOW: false, ENABLE_EARLY_DETECTION: false,
    SOURCE_TRACKING_PERCENTAGE: 100, CONFLICT_DETECTION_PERCENTAGE: 100, CONSOLIDATION_PERCENTAGE: 100,
    MAX_CONFLICTS_PER_IPO: 50, SOURCE_TRACKING_BATCH_SIZE: 100, ENABLED_SCRAPERS: [], ENABLED_IPO_IDS: [],
  },
  shouldUseFeature: () => true,
  getFeatureStatus: vi.fn(),
  validateFeatureFlags: vi.fn(),
  logFeatureFlags: vi.fn(),
}));

import { DataConsolidationService } from '../../../src/services/data-consolidation-service.js';
import {
  persistFilingExtraction,
  type FilingExtraction,
  type FilingPersisterDeps,
} from '../../../src/services/filing-persister';

const IPO_ID = '6a7e3291-b9b8-4918-a011-868c7e8be5c8';
const FINAL_SIZE = '6317100000.00';
const RECORD = { tableName: 'ipos', rowKey: '', fieldName: 'issueSize', source: 'DRHP', dataLineage: { docType: 'PROSPECTUS', documentId: 'prospectus' }, updatedAt: new Date('2026-12-10T04:00:00Z') };

describe('filing-persister + consolidator: prospectus then RHP (OD-391)', () => {
  it.each(['docType', 'documentType'])('leaves the stored issue size at the prospectus figure (lineage key %s)', async (key) => {
    const record = { ...RECORD, dataLineage: { [key]: 'PROSPECTUS', documentId: 'prospectus' } };
    let stored: unknown = FINAL_SIZE;
    const sources = {
      findByIPOId: vi.fn(async () => [record]),
      findByField: vi.fn(async (_i: string, t: string, c: string) => (t === 'ipos' && c === 'issueSize' ? record : null)),
      trackFieldUpdate: vi.fn(async () => ({})),
    };
    const conflicts = {
      logConflict: vi.fn(), upsertConflict: vi.fn(async () => ({ id: 'c' })), autoResolveConverged: vi.fn(),
      findUnresolvedForIPO: vi.fn(async () => []), resolveConflict: vi.fn(),
    };
    const consolidator = new DataConsolidationService(sources as unknown as FieldSourcesRepository, conflicts as unknown as DataConflictsRepository);
    upsertIPOMock.mockImplementation(async (_s: unknown, scraped: Record<string, unknown>) => {
      if (scraped.issueSize === undefined) return IPO_ID;
      const result = await consolidator.consolidateIPOData({
        ipoId: IPO_ID, tableName: 'ipos', incomingData: { issueSize: scraped.issueSize },
        existingData: { issueSize: stored }, source: 'DRHP', incomingLineage: { docType: 'RHP', documentId: 'rhp' },
      });
      stored = result.consolidatedData.issueSize ?? stored;
      return IPO_ID;
    });
    const deps = {
      ipoRepository: {
        findById: vi.fn(async () => ({
          id: IPO_ID, companyName: 'Swara Baby Products Limited', slug: 'swara-baby-products', segment: 'MAINBOARD',
          offeringType: 'IPO', status: 'LISTED', openDate: '2026-12-02', closeDate: '2026-12-04', issueSize: FINAL_SIZE,
        })),
      },
      financialStatements: { upsert: vi.fn(), listByIpo: vi.fn(async () => []) },
      ipoValuation: { upsert: vi.fn(async (r: unknown) => r) },
      promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
      intermediaries: { replaceForIpo: vi.fn(async () => []) },
      brlmTrackRecord: { upsert: vi.fn() },
      peerCompanies: { replaceForIpo: vi.fn(async () => []) },
      financialData: { upsert: vi.fn(async (r: unknown) => r) },
      fieldSources: sources,
      ipoDetailsWriter: { upsert: vi.fn(async () => undefined) },
    } as unknown as FilingPersisterDeps;
    const fields: FilingExtraction['fields'] = {};
    for (const [k, v] of Object.entries({ headline_source: 'PROSPECTUS_COVER', total_offer_amount_at_cap: 8000 })) {
      fields[k] = { value: v, page: 1, quote: `${k} ${v}`, check: { name: k, passed: true } };
    }
    await persistFilingExtraction(
      IPO_ID,
      { doc_type: 'RHP', source_doc: 'swara.pdf', pages: 3, extraction_status: 'OK', unit: 'millions', fiscal_years: [], fields },
      { docType: 'RHP', apply: true, documentId: 'rhp' },
      deps
    );
    expect(Number(stored)).toBe(Number(FINAL_SIZE));
  });
});
