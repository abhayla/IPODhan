/**
 * Travelstack Tech (staging + prod, 2026-12-12): ipos.issue_size stayed at the DRHP's Rs 662.65 Cr
 * (6,626,500,000) while the final RHP and Chittorgarh print Rs 646.37 Cr.
 *
 * RCA: every offer document is written under the single source `DRHP`. A DRHP-vs-DRHP conflict on a
 * field with no `sameSourceRefresh` opt-in falls to SOURCE_CHANGED_OWN_VALUE ("keep the stored value"),
 * so the draft's number could never be replaced by the final document's. Only price band, lot size,
 * name, registrar and segment had opted in.
 *
 * Class: every `ipos` field a filing writes under source DRHP (issue size, face value, issue type,
 * sector, description, ISIN, CIN, lead managers, ...) where a later document of higher rank states a
 * different value. Spec basis: data-sourcing-pull-model.md §1 "Document type order inside rank 1"
 * (final post-issue facts PROSPECTUS > CORRIGENDUM > PRICE_BAND_AD > RHP > DRHP; "an older draft can
 * never overwrite a final advertisement"), OD-30, OD-154.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DataConsolidationService } from '../../../src/services/data-consolidation-service.js';
import { FIELD_PRIORITY_MATRIX, allowsSameSourceRefresh } from '../../../src/config/field-priority-matrix.js';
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

function storedDoc(fieldName: string, value: string, docType: string, documentId: string) {
  const at = new Date('2026-12-01T08:54:00Z');
  return {
    ipoId: 'ipo-travelstack', tableName: 'ipos', fieldName, source: 'DRHP', value, confidence: 95,
    dataLineage: { method: 'FILING_EXTRACTION', docType, documentId },
    previousValue: null, previousSource: null, updatedAt: at, createdAt: at,
  };
}

function fromUpsert(field: string, value: unknown, docType: string, documentId: string) {
  return {
    ipoId: 'ipo-travelstack',
    tableName: 'ipos',
    incomingData: { [field]: value },
    source: 'DRHP' as const,
    incomingLineage: { method: 'FILING_EXTRACTION', docType, documentId },
    confidence: 100,
    scrapedAt: new Date('2026-12-01T19:18:00Z'),
  };
}

let service: DataConsolidationService;
beforeEach(() => {
  vi.clearAllMocks();
  service = new DataConsolidationService(fieldSources, conflicts);
});

describe('a later offer document replaces the draft (Travelstack issue size 662.65 vs 646.37 Cr)', () => {
  it('issueSize: the RHP value replaces the DRHP value', async () => {
    vi.mocked(fieldSources.findByIPOId).mockResolvedValue([storedDoc('issueSize', '6626500000', 'DRHP', 'drhp-1')] as never);
    const r = await service.consolidateIPOData(fromUpsert('issueSize', 6463700000, 'RHP', 'rhp-1') as never);
    expect(Number(r.consolidatedData.issueSize)).toBe(6463700000);
  });

  it('issueSize: a DRHP re-read after the RHP never replaces the RHP value (control)', async () => {
    vi.mocked(fieldSources.findByIPOId).mockResolvedValue([storedDoc('issueSize', '6463700000', 'RHP', 'rhp-1')] as never);
    const r = await service.consolidateIPOData(fromUpsert('issueSize', 6626500000, 'DRHP', 'drhp-1') as never);
    expect(Number(r.consolidatedData.issueSize)).toBe(6463700000);
  });

  it('issueSize: a price band ad replaces the RHP value (the manifest ranks PRICE_BAND_AD, so the price-dependent order applies)', async () => {
    vi.mocked(fieldSources.findByIPOId).mockResolvedValue([storedDoc('issueSize', '6626500000', 'RHP', 'rhp-1')] as never);
    const r = await service.consolidateIPOData(fromUpsert('issueSize', 6463700000, 'PRICE_BAND_AD', 'ad-1') as never);
    expect(Number(r.consolidatedData.issueSize)).toBe(6463700000);
  });

  it('faceValue (same class): the RHP value replaces the DRHP value', async () => {
    vi.mocked(fieldSources.findByIPOId).mockResolvedValue([storedDoc('faceValue', '10', 'DRHP', 'drhp-1')] as never);
    const r = await service.consolidateIPOData(fromUpsert('faceValue', 1, 'RHP', 'rhp-1') as never);
    expect(Number(r.consolidatedData.faceValue)).toBe(1);
  });
});

describe('safety of the grant', () => {
  it('a stored row with no docType is kept against a re-read DRHP (cannot be ranked)', async () => {
    const row = storedDoc('issueSize', '6463700000', 'RHP', 'rhp-1');
    row.dataLineage = { method: 'FILING_EXTRACTION' } as never;
    vi.mocked(fieldSources.findByIPOId).mockResolvedValue([row] as never);
    const r = await service.consolidateIPOData(fromUpsert('issueSize', 6626500000, 'DRHP', 'drhp-1') as never);
    expect(Number(r.consolidatedData.issueSize)).toBe(6463700000);
  });

  it('websites get no self-refresh from the grant', () => {
    for (const src of ['CHITTORGARH', 'NSE', 'BSE'] as const) expect(allowsSameSourceRefresh('issueSize', src)).toBe(false);
  });
});

describe('class guard: no document-written field may be stuck on its first document', () => {
  // Fields where an exchange, not a document, holds the live truth stay as decided (W-117, OD-73).
  const EXCHANGE_OWNED = new Set(['openDate', 'closeDate', 'listingDate', 'allotmentDate']);
  const documentFields = Object.entries(FIELD_PRIORITY_MATRIX)
    .filter(([name, rules]) => rules.sources.includes('DRHP') && !EXCHANGE_OWNED.has(name))
    .map(([name]) => name);

  it('finds document fields to check', () => {
    expect(documentFields.length).toBeGreaterThan(20);
  });

  it.each(documentFields)('%s: DRHP (every offer document) may refresh its own stored value', (field) => {
    expect(allowsSameSourceRefresh(field, 'DRHP')).toBe(true);
  });
});

describe('columns with no matrix entry but a DOC rank in the field manifest', () => {
  it('every singleton-table document column may be refreshed by a later document, never by a website', async () => {
    const { loadFieldManifest } = await import('../../../src/config/field-manifest-loader.js');
    const fields = loadFieldManifest().fields as Record<string, { rank?: Record<string, string[]> }>;
    const singleton = new Set(['ipos', 'ipo_details', 'financial_data', 'ipo_valuation']);
    const camel = (c: string) => c.replace(/_([a-z0-9])/g, (_m, x: string) => x.toUpperCase());
    const docCols = Object.entries(fields)
      .filter(([k, v]) => singleton.has(k.split('.')[0]) && Object.values(v.rank ?? {}).some((r) => r.includes('DOC')))
      .map(([k]) => k.split('.') as [string, string]);
    expect(docCols.length).toBeGreaterThan(40);
    for (const [table, col] of docCols) {
      if (['symbol', 'openDate', 'closeDate', 'listingDate', 'allotmentDate'].includes(camel(col))) continue;
      expect(allowsSameSourceRefresh(col, 'DRHP', table), `${table}.${col}`).toBe(true);
      // OD-240: Chittorgarh may refresh only its OWN earlier value of the KPI rows it republishes after the RHP.
      const od240 = table === 'financial_data' && ['roe', 'ronw', 'debtToEquity', 'preIpoEps', 'postIpoEps'].includes(camel(col));
      expect(allowsSameSourceRefresh(col, 'CHITTORGARH', table), `${table}.${col} website`).toBe(od240);
    }
  });

  it('ipo_details.ofs_issue: the RHP value replaces the DRHP value', async () => {
    const row = storedDoc('ofsIssue', '4626520000', 'DRHP', 'drhp-1');
    row.tableName = 'ipo_details';
    vi.mocked(fieldSources.findByIPOId).mockResolvedValue([row] as never);
    const input = { ...fromUpsert('ofsIssue', 4463700000, 'RHP', 'rhp-1'), tableName: 'ipo_details' };
    const r = await service.consolidateIPOData(input as never);
    expect(Number(r.consolidatedData.ofsIssue)).toBe(4463700000);
  });
});
