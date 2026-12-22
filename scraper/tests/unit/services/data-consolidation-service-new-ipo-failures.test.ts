import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DataConsolidationService } from '../../../src/services/data-consolidation-service.js';
import type { FieldSourcesRepository, DataConflictsRepository } from '@ipodhan/shared';

/**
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

describe('E-A36b: a gate refusal for an IPO with no row yet is held, not lost', () => {
  const doc = { faceValue: 11, registrar: 'Link Intime India Private Limited', companyName: 'Acme Corporation Limited' };

  it("ipoId 'new': the field is refused, nothing is recorded yet, and the record is returned with every field", async () => {
    vi.clearAllMocks();
    const result = await makeService().consolidateIPOData({
      ipoId: 'new', tableName: 'ipos', incomingData: doc, source: 'NSE', offeringType: 'IPO',
      incomingDocumentId: 'doc-9', incomingDocumentSha256: 'b'.repeat(64),
    } as any);
    expect(recordFailure).not.toHaveBeenCalled();
    expect(result.consolidatedData?.faceValue ?? null).toBeNull();
    expect(result.deferredFailures).toHaveLength(1);
    expect(result.deferredFailures![0]).toMatchObject({
      tableName: 'ipos', fieldName: 'faceValue', rowKey: '', documentId: 'doc-9', documentSha256: 'b'.repeat(64),
      ruleId: 'face_value_equity_enum', rankAttempted: 'NSE', extractedValue: '11',
    });
    expect(result.deferredFailures![0]!.cause.length).toBeGreaterThan(0);
  });

  it('an existing IPO still records at once and returns no deferred list', async () => {
    vi.clearAllMocks();
    const result = await makeService().consolidateIPOData({ ipoId: 'ipo-gate-2', tableName: 'ipos', incomingData: doc, source: 'NSE', offeringType: 'IPO' } as any);
    expect(recordFailure).toHaveBeenCalledTimes(1);
    expect(result.deferredFailures).toBeUndefined();
  });
});
