/**
 * OD-180 (2026-12-13, amends OD-75): until an IPO lists, CHITTORGARH may replace ITS OWN earlier
 * issue size (fresh issue and OFS follow through the report-82 fill door). Measured on staging at 400 days: 51 issue sizes differ from
 * the reference and the sampled rows are a source's early figure its own final figure never replaced
 * (steamhouse-india-ltd plan row: "consolidator kept CHITTORGARH value 4250000000.00 over CHITTORGARH
 * 4140000000"). Each case runs the REAL `consolidateIPOData`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DataConsolidationService } from '../../../src/services/data-consolidation-service.js';
import { allowsWebsiteSelfCorrection } from '../../../src/config/field-priority-matrix.js';
import type { FieldSourcesRepository, DataConflictsRepository } from '@ipodhan/shared';

vi.mock('../../../src/config/feature-flags.js', () => ({
  FEATURE_FLAGS: {
    ENABLE_SOURCE_TRACKING: true,
    ENABLE_CONFLICT_DETECTION: true,
    ENABLE_DATA_CONSOLIDATION: true,
    ENABLE_POLICY_WRITER: true,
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

const OLD = new Date('2026-09-04T04:30:31Z');
const NEW = new Date('2026-09-20T03:15:00Z');

function stored(fieldName: string, source: string, value: unknown) {
  return {
    ipoId: 'ipo-od180', tableName: 'ipos', rowKey: '', fieldName, source, value, confidence: 60,
    dataLineage: null, previousValue: null, previousSource: null, updatedAt: OLD, createdAt: OLD,
  };
}

async function write(service: DataConsolidationService, field: string, storedSource: string, storedValue: string, incoming: number, source: string, status: string, scrapedAt = NEW) {
  vi.mocked(fieldSources.findByIPOId).mockResolvedValue([stored(field, storedSource, storedValue)] as never);
  return service.consolidateIPOData({
    ipoId: 'ipo-od180',
    tableName: 'ipos',
    incomingData: { [field]: incoming },
    source: source as never,
    confidence: 60,
    existingData: { status, segment: 'MAINBOARD', [field]: storedValue },
    scrapedAt,
  });
}

describe('OD-180: a website corrects its own issue size until the IPO lists', () => {
  let service: DataConsolidationService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new DataConsolidationService(fieldSources, conflicts);
    vi.mocked(conflicts.upsertConflict).mockResolvedValue({} as never);
    vi.mocked(conflicts.findUnresolvedForIPO).mockResolvedValue([] as never);
  });

  for (const status of ['UPCOMING', 'OPEN', 'CLOSED']) {
    it(`CHITTORGARH replaces its own earlier issue size on a ${status} IPO (Steamhouse 425 cr -> 414 cr)`, async () => {
      const result = await write(service, 'issueSize', 'CHITTORGARH', '4250000000.00', 4140000000, 'CHITTORGARH', status);
      expect(result.fieldsUpdated).toBe(1);
      expect(Number(result.consolidatedData.issueSize)).toBe(4140000000);
    });
  }

  it('a LISTED IPO keeps the stored value (frozen at listing; OD-75 row still recorded)', async () => {
    const result = await write(service, 'issueSize', 'CHITTORGARH', '4250000000.00', 4140000000, 'CHITTORGARH', 'LISTED');
    expect(result.fieldsUpdated).toBe(0);
    expect(Number(result.consolidatedData.issueSize)).toBe(4250000000);
  });

  it('an OLDER read never replaces a newer stored value', async () => {
    const result = await write(service, 'issueSize', 'CHITTORGARH', '4250000000.00', 4140000000, 'CHITTORGARH', 'CLOSED', new Date('2026-09-01T00:00:00Z'));
    expect(result.fieldsUpdated).toBe(0);
  });

  it('a live read with no read time is the newest read and replaces (the walk and the cycle door pass none)', async () => {
    vi.mocked(fieldSources.findByIPOId).mockResolvedValue([stored('issueSize', 'CHITTORGARH', '4250000000.00')] as never);
    const result = await service.consolidateIPOData({
      ipoId: 'ipo-od180',
      tableName: 'ipos',
      incomingData: { issueSize: 4140000000 },
      source: 'CHITTORGARH',
      confidence: 60,
      existingData: { status: 'CLOSED', segment: 'MAINBOARD', issueSize: '4250000000.00' },
    });
    expect(result.fieldsUpdated).toBe(1);
  });

  it('with no stored status the rule fails closed', async () => {
    vi.mocked(fieldSources.findByIPOId).mockResolvedValue([stored('issueSize', 'CHITTORGARH', '4250000000.00')] as never);
    const result = await service.consolidateIPOData({
      ipoId: 'ipo-od180',
      tableName: 'ipos',
      incomingData: { issueSize: 4140000000 },
      source: 'CHITTORGARH',
      confidence: 60,
      existingData: { segment: 'MAINBOARD', issueSize: '4250000000.00' },
      scrapedAt: NEW,
    });
    expect(result.fieldsUpdated).toBe(0);
  });

  it('the right covers money totals only: CHITTORGARH still cannot move its own price band (OD-75 unchanged)', async () => {
    const result = await write(service, 'priceRangeMin', 'CHITTORGARH', '126.00', 130, 'CHITTORGARH', 'CLOSED');
    expect(result.fieldsUpdated).toBe(0);
  });

  it('CHITTORGARH still cannot replace an ADMIN or a document value', async () => {
    expect((await write(service, 'issueSize', 'ADMIN', '4250000000.00', 4140000000, 'CHITTORGARH', 'CLOSED')).fieldsUpdated).toBe(0);
    expect((await write(service, 'issueSize', 'DRHP', '4250000000.00', 4140000000, 'CHITTORGARH', 'CLOSED')).fieldsUpdated).toBe(0);
  });

  it('answer states of the rule itself', () => {
    expect(allowsWebsiteSelfCorrection('issueSize', 'CHITTORGARH', 'CLOSED')).toBe(true);
    expect(allowsWebsiteSelfCorrection('issue_size', 'CHITTORGARH', 'OPEN')).toBe(true);
    // fresh issue and OFS reach the page through the report-82 fill door, not this rule (see the matrix note).
    expect(allowsWebsiteSelfCorrection('freshIssue', 'CHITTORGARH', 'CLOSED')).toBe(false);
    expect(allowsWebsiteSelfCorrection('ofsIssue', 'CHITTORGARH', 'CLOSED')).toBe(false);
    expect(allowsWebsiteSelfCorrection('issueSize', 'CHITTORGARH', 'LISTED')).toBe(false);
    expect(allowsWebsiteSelfCorrection('issueSize', 'CHITTORGARH', 'WITHDRAWN')).toBe(false);
    expect(allowsWebsiteSelfCorrection('issueSize', 'CHITTORGARH', undefined)).toBe(false);
    expect(allowsWebsiteSelfCorrection('issueSize', 'NSE', 'CLOSED')).toBe(false);
    expect(allowsWebsiteSelfCorrection('lotSize', 'CHITTORGARH', 'CLOSED')).toBe(false);
  });
});
