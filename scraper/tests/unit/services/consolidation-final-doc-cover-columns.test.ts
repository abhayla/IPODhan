/**
 * A13: what the consolidator does with the value the filing persister now lets through for a cover
 * column a draft stored (both documents write as source DRHP).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DataConsolidationService } from '../../../src/services/data-consolidation-service.js';
import type { FieldSourcesRepository, DataConflictsRepository } from '@ipodhan/shared';
import { pickSupersedingReceipt } from '../../../src/services/cover-column-supersede.js';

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

const DRAFT = 'Link Intime India Private Limited';
const FINAL = 'MUFG Intime India Private Limited';
const sources = { findByIPOId: vi.fn(), trackFieldUpdate: vi.fn(async () => ({})), findByField: vi.fn() };
const conflicts = {
  logConflict: vi.fn(), upsertConflict: vi.fn(async () => ({ id: 'c' })), autoResolveConverged: vi.fn(),
  findUnresolvedForIPO: vi.fn(async () => []), resolveConflict: vi.fn(),
};

async function consolidate(fieldName: string, stored: unknown, incoming: unknown, dataLineage: unknown) {
  sources.findByIPOId.mockResolvedValue([
    { tableName: 'ipos', rowKey: '', fieldName, source: 'DRHP', dataLineage, updatedAt: new Date('2026-12-17T04:10:09Z') },
  ]);
  const service = new DataConsolidationService(
    sources as unknown as FieldSourcesRepository,
    conflicts as unknown as DataConflictsRepository
  );
  const result = await service.consolidateIPOData({
    ipoId: '809bb20e-a1ad-44e9-9e94-6ebfa972453a',
    tableName: 'ipos',
    incomingData: { [fieldName]: incoming },
    existingData: { [fieldName]: stored },
    source: 'DRHP',
    incomingLineage: { docType: 'RHP', documentId: 'afcb44da' },
  });
  return result.consolidatedData[fieldName];
}

describe('consolidation: the RHP value over the DRHP value in a cover column (A13)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('registrar is replaced even when the stored provenance names no document (lohia-corp)', async () => {
    expect(await consolidate('registrar', DRAFT, FINAL, null)).toBe(FINAL);
  });

  it.each(['leadManagers', 'objectives'])('%s is replaced when the stored provenance names the DRHP', async (field) => {
    expect(await consolidate(field, ['A'], ['B'], { docType: 'DRHP', documentId: '7c5561ff' })).toEqual(['B']);
  });
});

describe('stored-row repair plan: the same decision as the live path (A13)', () => {
  const receipt = (value: string, docType: string) => ({ value, document: { docType, documentId: docType, filingDate: null } });
  const plan = (stored: string, receipts: ReturnType<typeof receipt>[]) =>
    pickSupersedingReceipt({ column: 'registrar', stored, provenance: { source: 'DRHP', dataLineage: null }, receipts });

  it('lohia-corp: the RHP value replaces the stored DRHP value', () => {
    expect(plan(DRAFT, [receipt(DRAFT, 'DRHP'), receipt(FINAL, 'RHP')])?.value).toBe(FINAL);
  });

  it('keeps a stored value the final document printed', () => {
    expect(plan(FINAL, [receipt(DRAFT, 'DRHP'), receipt(FINAL, 'RHP')])).toBeNull();
  });
});
