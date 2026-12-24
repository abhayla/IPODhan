/**
 * E-doc-eps-followups W3: a stored cell the writer blanked (an impossible figure, E-doc-eps-share-count) keeps
 * its old field_sources row. The consolidator must judge the blank cell, never bring the old value back.
 * Real values: Oswal Cables DRHP p285, the share count 18,90,00,000 once stored as basic EPS; the EPS is 1.58.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DataConsolidationService } from '../../../src/services/data-consolidation-service.js';
import type { FieldSourcesRepository, DataConflictsRepository } from '@ipodhan/shared';

vi.mock('../../../src/config/feature-flags.js', () => ({
  FEATURE_FLAGS: {
    ENABLE_SOURCE_TRACKING: true,
    ENABLE_CONFLICT_DETECTION: true,
    ENABLE_DATA_CONSOLIDATION: true,
    SHADOW_MODE: false,
    DEBUG_DATA_FLOW: false,
    ENABLE_EARLY_DETECTION: false,
    SOURCE_TRACKING_PERCENTAGE: 100,
    CONFLICT_DETECTION_PERCENTAGE: 100,
    CONSOLIDATION_PERCENTAGE: 100,
    MAX_CONFLICTS_PER_IPO: 50,
    SOURCE_TRACKING_BATCH_SIZE: 100,
    ENABLED_SCRAPERS: [],
    ENABLED_IPO_IDS: [],
  },
  shouldUseFeature: () => true,
  getFeatureStatus: vi.fn(),
  validateFeatureFlags: vi.fn(),
  logFeatureFlags: vi.fn(),
}));

const sources = { findByIPOId: vi.fn(), trackFieldUpdate: vi.fn(), findByField: vi.fn() };
const conflicts = {
  logConflict: vi.fn(),
  upsertConflict: vi.fn(),
  autoResolveConverged: vi.fn(),
  findUnresolvedForIPO: vi.fn(),
  resolveConflict: vi.fn(),
};

const ROW_KEY = 'FY2023:CONSOLIDATED';
const staleShareCount = (source: string) => [
  {
    ipoId: 'oswal',
    tableName: 'financial_statements',
    rowKey: ROW_KEY,
    fieldName: 'epsBasic',
    source,
    value: '189000000',
    confidence: 90,
    dataLineage: { docType: 'DRHP' },
    previousValue: null,
    previousSource: null,
    updatedAt: new Date('2026-12-20T00:00:00Z'),
    createdAt: new Date('2026-12-20T00:00:00Z'),
  },
];

describe('E-doc-eps-followups W3: a blanked cell never takes its old provenance value back', () => {
  const service = new DataConsolidationService(
    sources as unknown as FieldSourcesRepository,
    conflicts as unknown as DataConflictsRepository
  );
  const run = (source: 'DRHP' | 'CHITTORGARH', epsBasic: number | null, existingData?: Record<string, unknown>) =>
    service.consolidateIPOData({
      ipoId: 'oswal',
      tableName: 'financial_statements',
      rowKey: ROW_KEY,
      incomingData: { epsBasic },
      source,
      docType: source === 'DRHP' ? 'DRHP' : undefined,
      existingData,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    sources.findByIPOId.mockResolvedValue(staleShareCount('DRHP'));
    conflicts.findUnresolvedForIPO.mockResolvedValue([]);
  });

  it('the same source reading 1.58 again writes 1.58', async () => {
    const result = await run('DRHP', 1.58, { epsBasic: null });
    expect(result.consolidatedData.epsBasic).toBe(1.58);
  });

  it('a lower-ranked source fills the blank cell instead of the old share count', async () => {
    const result = await run('CHITTORGARH', 1.58, { epsBasic: null });
    expect(result.consolidatedData.epsBasic).toBe(1.58);
  });

  it('with no incoming figure the cell stays blank', async () => {
    const result = await run('CHITTORGARH', null, { epsBasic: null });
    expect(result.consolidatedData.epsBasic ?? null).toBeNull();
  });

  it('a caller that did not read the column still gets the provenance value (ADMIN keeps its figure)', async () => {
    sources.findByIPOId.mockResolvedValue(staleShareCount('ADMIN'));
    const result = await run('CHITTORGARH', 1.58, {});
    expect(result.consolidatedData.epsBasic).toBe('189000000');
  });
});
