/**
 * Empty never beats a real list (row E-fl-lm-repair): an empty array or blank-string list from a source is
 * the same as "no value", on either side of a conflict. Class: every list-valued field, every source.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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

const mockFieldSourcesRepo = {
  findByIPOId: vi.fn(),
  trackFieldUpdate: vi.fn(),
  findByField: vi.fn(),
} as unknown as FieldSourcesRepository;

const mockConflictsRepo = {
  logConflict: vi.fn(),
  upsertConflict: vi.fn(),
  autoResolveConverged: vi.fn(),
  findUnresolvedForIPO: vi.fn(),
  resolveConflict: vi.fn(),
} as unknown as DataConflictsRepository;


const IPO_ID = 'empty-never-beats-list-ipo';
const LIST = ['Wealth Mine Networks Private Limited'];

describe('an empty lead manager value never replaces or blocks a real list', () => {
  let service: DataConsolidationService;

  beforeEach(() => {
    service = new DataConsolidationService(mockFieldSourcesRepo, mockConflictsRepo);
    vi.clearAllMocks();
    vi.mocked(mockFieldSourcesRepo.trackFieldUpdate).mockResolvedValue({} as any);
    vi.mocked(mockConflictsRepo.upsertConflict).mockResolvedValue({ id: 'c-1' } as any);
    vi.mocked(mockConflictsRepo.logConflict).mockResolvedValue({} as any);
    vi.mocked(mockConflictsRepo.findUnresolvedForIPO).mockResolvedValue([] as any);
    vi.mocked(mockConflictsRepo.resolveConflict).mockResolvedValue({} as any);
    vi.mocked(mockConflictsRepo.autoResolveConverged).mockResolvedValue(0 as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const stored = (source: string) => [
    { fieldName: 'leadManagers', tableName: 'ipos', rowKey: '', source, confidence: 100, updatedAt: new Date('2026-08-20') },
  ];
  const finalOf = (r: any) => r.fieldResults.find((f: any) => f.fieldName === 'leadManagers')?.finalValue;

  it.each([[[]], [['']], [['  ']]])('a higher-ranked source saying %j does not replace the stored list', async (empty) => {
    vi.mocked(mockFieldSourcesRepo.findByIPOId).mockResolvedValue(stored('BSE') as any);
    const r = await service.consolidateIPOData({
      ipoId: IPO_ID, tableName: 'ipos', incomingData: { leadManagers: empty }, source: 'NSE',
      existingData: { leadManagers: LIST },
    });
    expect(finalOf(r)).toEqual(LIST);
  });

  it.each([[[]], [['']]])('a stored %j from a higher-ranked source does not block a lower source real list', async (empty) => {
    vi.mocked(mockFieldSourcesRepo.findByIPOId).mockResolvedValue(stored('NSE') as any);
    const r = await service.consolidateIPOData({
      ipoId: IPO_ID, tableName: 'ipos', incomingData: { leadManagers: LIST }, source: 'BSE',
      existingData: { leadManagers: empty },
    });
    expect(finalOf(r)).toEqual(LIST);
  });

  it('POSITIVE CONTROL: a higher-ranked real list still replaces a lower-ranked one', async () => {
    vi.mocked(mockFieldSourcesRepo.findByIPOId).mockResolvedValue(stored('BSE') as any);
    const r = await service.consolidateIPOData({
      ipoId: IPO_ID, tableName: 'ipos', incomingData: { leadManagers: ['Axis Capital Limited'] }, source: 'NSE',
      existingData: { leadManagers: LIST },
    });
    expect(finalOf(r)).toEqual(['Axis Capital Limited']);
  });
});
