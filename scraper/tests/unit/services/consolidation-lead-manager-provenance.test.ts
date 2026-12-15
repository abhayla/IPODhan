/**
 * E-fl-lm (prod floor m_brlm_nse_provenance, 39 rows 15 Dec 2026): consolidation must decide, and
 * record provenance, on the lead-manager list the write path will actually store.
 * sanitizeIpoWriteFields / sanitizeLeadManagers turn an empty list or one with no company-like name
 * into null; before the fix consolidation credited the source (NSE) with the raw list, and the create
 * door (createProvenanceFields) stamped confidence 100 for it, leaving "source NSE, column empty".
 * Class: every IPO row, every source that carries leadManagers, create and update.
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

const IPO_ID = 'lead-manager-shape-ipo';
const trackedFields = () =>
  vi.mocked(mockFieldSourcesRepo.trackFieldUpdate).mock.calls.map((c) => (c[0] as { fieldName: string }).fieldName);

describe('E-fl-lm: no provenance row for a lead-manager list that the write path will empty', () => {
  let service: DataConsolidationService;
  beforeEach(() => {
    service = new DataConsolidationService(mockFieldSourcesRepo, mockConflictsRepo);
    vi.clearAllMocks();
    vi.mocked(mockFieldSourcesRepo.findByIPOId).mockResolvedValue([] as any);
    vi.mocked(mockFieldSourcesRepo.trackFieldUpdate).mockResolvedValue({} as any);
    vi.mocked(mockConflictsRepo.upsertConflict).mockResolvedValue({ id: 'c-1' } as any);
    vi.mocked(mockConflictsRepo.logConflict).mockResolvedValue({} as any);
    vi.mocked(mockConflictsRepo.findUnresolvedForIPO).mockResolvedValue([] as any);
    vi.mocked(mockConflictsRepo.resolveConflict).mockResolvedValue({} as any);
    vi.mocked(mockConflictsRepo.autoResolveConverged).mockResolvedValue(0 as any);
  });
  afterEach(() => vi.restoreAllMocks());

  for (const [label, value] of [
    ['empty array', []],
    ['names with no company keyword', ['Pantomath', 'Beeline']],
    ['array holding only blanks', ['', '  ']],
  ] as const) {
    it(`${label}: sanitizeLeadManagers -> null, so no provenance row`, async () => {
      await service.consolidateIPOData({
        ipoId: IPO_ID, tableName: 'ipos',
        incomingData: { leadManagers: value as any, companyName: 'X Ltd' },
        source: 'NSE', existingData: { leadManagers: null },
      });
      expect(trackedFields()).not.toContain('leadManagers');
    });
  }

  it('CREATE path: a list the sanitizer empties comes back as no value, so no create provenance', async () => {
    const out = await service.consolidateIPOData({
      ipoId: 'new', tableName: 'ipos',
      incomingData: { leadManagers: [] as any, companyName: 'X Ltd' },
      source: 'NSE', existingData: {},
    } as any);
    const lm = out.fieldResults.find((f: any) => f.fieldName === 'leadManagers');
    expect(lm?.finalValue ?? null).toBeNull();
  });

  it('POSITIVE CONTROL: real names still get a provenance row', async () => {
    await service.consolidateIPOData({
      ipoId: IPO_ID, tableName: 'ipos',
      incomingData: { leadManagers: ['Holani Consultants Private Limited'] },
      source: 'NSE', existingData: { leadManagers: null },
    });
    expect(trackedFields()).toContain('leadManagers');
  });
});
