/**
 * OD-240 (row E-fin-kpi-stale): Integris Medtech kept roe 5.35 / ronw 1.48 / preIpoEps 6.52 (Chittorgarh, written
 * 20-29 Nov while UPCOMING) while its Chittorgarh page now prints 12.63 / 7.47 / 26.92 after the RHP.
 * RCA: the KPI matrix entries had no `sameSourceRefresh`, so CHITTORGARH-vs-CHITTORGARH fell to keep-existing.
 * Class: financial_data roe, ronw, debtToEquity, preIpoEps, postIpoEps, every IPO type, every status.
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

const fieldSources = { findByIPOId: vi.fn(), trackFieldUpdate: vi.fn(), findByField: vi.fn() } as unknown as FieldSourcesRepository;
const conflicts = {
  logConflict: vi.fn(),
  upsertConflict: vi.fn(),
  autoResolveConverged: vi.fn(),
  findUnresolvedForIPO: vi.fn(),
} as unknown as DataConflictsRepository;


function stored(fieldName: string, value: string, source: string) {
  const at = new Date('2026-11-20T08:00:00Z');
  return {
    ipoId: 'ipo-integris', tableName: 'financial_data', fieldName, source, value, confidence: 80,
    dataLineage: { method: 'SCRAPED' }, previousValue: null, previousSource: null, updatedAt: at, createdAt: at,
  };
}
function incoming(field: string, value: number, source: 'CHITTORGARH' | 'DRHP') {
  return {
    ipoId: 'ipo-integris', tableName: 'financial_data', incomingData: { [field]: value }, source,
    confidence: 80, scrapedAt: new Date('2026-12-16T08:00:00Z'),
  };
}

let service: DataConsolidationService;
beforeEach(() => {
  vi.clearAllMocks();
  service = new DataConsolidationService(fieldSources, conflicts);
});

describe('Chittorgarh republishes its KPI table after the RHP', () => {
  it.each([
    ['roe', '5.35', 12.63],
    ['ronw', '1.48', 7.47],
    ['preIpoEps', '6.52', 26.92],
    ['debtToEquity', '0.9', 0.4],
    ['postIpoEps', '4.1', 9.3],
  ])('%s: the new Chittorgarh value replaces the earlier Chittorgarh value', async (field, old, next) => {
    vi.mocked(fieldSources.findByIPOId).mockResolvedValue([stored(field, old, 'CHITTORGARH')] as never);
    const r = await service.consolidateIPOData(incoming(field, next, 'CHITTORGARH') as never);
    expect(Number(r.consolidatedData[field])).toBe(next);
  });

  it('a document value is never replaced by Chittorgarh (OD-73)', async () => {
    vi.mocked(fieldSources.findByIPOId).mockResolvedValue([stored('roe', '5.35', 'DRHP')] as never);
    const r = await service.consolidateIPOData(incoming('roe', 12.63, 'CHITTORGARH') as never);
    expect(Number(r.consolidatedData.roe)).toBe(5.35);
  });

  it('an admin value is never replaced by Chittorgarh', async () => {
    vi.mocked(fieldSources.findByIPOId).mockResolvedValue([stored('roe', '5.35', 'ADMIN')] as never);
    const r = await service.consolidateIPOData(incoming('roe', 12.63, 'CHITTORGARH') as never);
    expect(Number(r.consolidatedData.roe)).toBe(5.35);
  });
});
