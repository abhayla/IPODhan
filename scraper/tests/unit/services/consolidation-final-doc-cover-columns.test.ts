/**
 * A13: what the consolidator does with the value the filing persister now lets through for a cover
 * column a draft stored (both documents write as source DRHP).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DataConsolidationService } from '../../../src/services/data-consolidation-service.js';
import type { FieldSourcesRepository, DataConflictsRepository } from '@ipodhan/shared';
import { laterDocumentSupersedes, pickSupersedingReceipt } from '../../../src/services/cover-column-supersede.js';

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

  it('the RHP ISIN replaces the ISIN the DRHP stored (E-isin-draft-kept)', async () => {
    expect(await consolidate('isin', 'INE455K01017', 'INE2HP101027', { docType: 'DRHP', documentId: '7c5561ff' })).toBe('INE2HP101027');
  });

  it.each(['leadManagers', 'objectives'])('%s is replaced when the stored provenance names the DRHP', async (field) => {
    expect(await consolidate(field, ['A'], ['B'], { docType: 'DRHP', documentId: '7c5561ff' })).toEqual(['B']);
  });
});

describe('consolidation: a lead manager list corrected only in case or order (E-lead-manager-child-drift)', () => {
  beforeEach(() => vi.clearAllMocks());
  const stored = ['Axis Capital Limited', 'ICICI Securities Limited'];
  const recased = ['AXIS Capital Limited', 'ICICI Securities Limited'];
  const reordered = ['ICICI Securities Limited', 'Axis Capital Limited'];

  it.each([recased, reordered])('the RHP read replaces the DRHP list %j', async (...incoming) => {
    expect(await consolidate('leadManagers', stored, incoming, { docType: 'DRHP', documentId: '7c5561ff' })).toEqual(incoming);
  });

  it('the draft never re-spells a list the RHP stored', async () => {
    sources.findByIPOId.mockResolvedValue([
      { tableName: 'ipos', rowKey: '', fieldName: 'leadManagers', source: 'DRHP', dataLineage: { docType: 'RHP', documentId: 'r' }, updatedAt: new Date('2026-12-17T04:10:09Z') },
    ]);
    const service = new DataConsolidationService(sources as unknown as FieldSourcesRepository, conflicts as unknown as DataConflictsRepository);
    const result = await service.consolidateIPOData({
      ipoId: '809bb20e-a1ad-44e9-9e94-6ebfa972453a', tableName: 'ipos', incomingData: { leadManagers: recased },
      existingData: { leadManagers: stored }, source: 'DRHP', incomingLineage: { docType: 'DRHP', documentId: 'd' },
    });
    expect(result.consolidatedData.leadManagers).toEqual(stored);
  });

  it('a lower-ranked source repeating the list in another case changes nothing', async () => {
    sources.findByIPOId.mockResolvedValue([
      { tableName: 'ipos', rowKey: '', fieldName: 'leadManagers', source: 'DRHP', dataLineage: null, updatedAt: new Date('2026-12-17T04:10:09Z') },
    ]);
    const service = new DataConsolidationService(sources as unknown as FieldSourcesRepository, conflicts as unknown as DataConflictsRepository);
    const result = await service.consolidateIPOData({
      ipoId: '809bb20e-a1ad-44e9-9e94-6ebfa972453a', tableName: 'ipos', incomingData: { leadManagers: recased },
      existingData: { leadManagers: stored }, source: 'BSE',
    });
    expect(result.consolidatedData.leadManagers).toEqual(stored);
    expect(conflicts.upsertConflict).not.toHaveBeenCalled();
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

describe('a shorter objects list from the final document (OD-325)', () => {
  const line = (sno: number, basis?: 'table') => ({ sno, description: `Object ${sno}`, amount: sno, ...(basis ? { basis } : {}) });
  const supersedes = (incoming: unknown) =>
    laterDocumentSupersedes({
      column: 'objectives',
      stored: [line(1, 'table'), line(2, 'table'), line(3, 'table')],
      incoming,
      incomingDocument: { docType: 'RHP', documentId: 'rhp-1' },
      provenance: { source: 'DRHP', dataLineage: { docType: 'DRHP', documentId: 'drhp-1' } },
      receipts: [],
    });

  it('replaces the draft list when it was read from the ruled table, which is whole or refused', () => {
    expect(supersedes([line(1, 'table'), line(2, 'table')])).toBe(true);
    expect(supersedes([line(1), line(2)])).toBe(false);
  });
});
