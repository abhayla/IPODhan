import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DataConsolidationService } from '../../../src/services/data-consolidation-service.js';
import type { FieldSourcesRepository, DataConflictsRepository } from '@ipodhan/shared';

/**
 * E3b (OD-212): the REAL consolidateField decides the two bid-limit fields: a document (written as source DRHP)
 * beats a stored NSE value, a stored ADMIN value is kept, an out-of-range number is refused. Same harness as the
 * item 4 gate test below.
 *
 * Item 4 (OD-21) — the gate inside the REAL `consolidateField`, not a
 * re-implementation of the rule engine.
 *
 * The load-bearing assertion in this file is NOT "a bad value is dropped"
 * (the pure evaluator's own test covers the rules). It is that a bad value is
 * dropped ON ITS OWN: one failing field must not take the four good fields on
 * the same document with it, and a field no rule was ever written to judge
 * must be KEPT, not blanked.
 */

vi.mock('../../../src/config/feature-flags.js', () => ({
  FEATURE_FLAGS: {
    ENABLE_SOURCE_TRACKING: true,
    ENABLE_CONFLICT_DETECTION: true,
    ENABLE_DATA_CONSOLIDATION: true,
    ENABLE_FIELD_EXTRACTION_VALIDATION: true,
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
  findByIPOId: vi.fn().mockResolvedValue([]),
  trackFieldUpdate: vi.fn(),
  findByField: vi.fn(),
} as unknown as FieldSourcesRepository;

const mockConflictsRepo = {
  logConflict: vi.fn(),
  upsertConflict: vi.fn(),
  autoResolveConverged: vi.fn(),
  findUnresolvedForIPO: vi.fn().mockResolvedValue([]),
} as unknown as DataConflictsRepository;

const recordFailure = vi.fn().mockResolvedValue({ id: 'fef-1' });
const markResolved = vi.fn().mockResolvedValue(0);

function makeService() {
  return new DataConsolidationService(
    mockFieldSourcesRepo,
    mockConflictsRepo,
    undefined,
    { recordFailure, markResolved },
    new Set<string>()
  );
}


const stored = (fieldName: string, source: string, value: number) =>
  [{ ipoId: 'ipo-b', tableName: 'ipo_details', fieldName, source, value, confidence: 95, dataLineage: null,
     previousValue: null, previousSource: null, updatedAt: new Date(0), createdAt: new Date(0) }] as any;

describe('E3b - bid limit fields through the real consolidateField', () => {
  let service: DataConsolidationService;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(mockConflictsRepo.findUnresolvedForIPO).mockResolvedValue([] as any);
    service = makeService();
  });
  const run = (source: string, data: Record<string, unknown>) =>
    service.consolidateIPOData({ ipoId: 'ipo-b', tableName: 'ipo_details', incomingData: data, source: source as any, offeringType: 'IPO' });

  it('a document reading (DRHP) beats a stored NSE value', async () => {
    vi.mocked(mockFieldSourcesRepo.findByIPOId).mockResolvedValue(stored('maxRetailSubscription', 'NSE', 150000));
    const r = await run('DRHP', { maxRetailSubscription: 200000 });
    expect(r.consolidatedData.maxRetailSubscription).toBe(200000);
  });

  it('a stored ADMIN value is kept against a document reading', async () => {
    vi.mocked(mockFieldSourcesRepo.findByIPOId).mockResolvedValue(stored('maxRetailSubscription', 'ADMIN', 250000));
    const r = await run('DRHP', { maxRetailSubscription: 200000 });
    expect(r.consolidatedData.maxRetailSubscription ?? 250000).toBe(250000);
  });

  it('an out-of-range number is refused and the in-range sibling still writes', async () => {
    vi.mocked(mockFieldSourcesRepo.findByIPOId).mockResolvedValue([] as any);
    const r = await run('NSE', { maxRetailSubscription: 20, maxEmployeeSubscription: 500000 });
    expect(r.consolidatedData.maxRetailSubscription ?? null).toBeNull();
    expect(r.consolidatedData.maxEmployeeSubscription).toBe(500000);
  });
});
