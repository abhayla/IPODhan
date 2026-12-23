/**
 * Oswal Cables (staging + prod, 2026-12-23): the RHP was on file and read, yet the page kept the
 * DRHP's EBITDA (FY24 39.48 instead of 34.28 Cr, FY25 58.67 instead of 53.63 Cr).
 *
 * RCA: every offer document is written under the single source `DRHP`, and the child-table
 * consolidation call stored no document type, so an RHP could not be ranked against the DRHP's
 * figure and the stored value was kept. With consolidation off (production) nothing ranked them at
 * all, so a DRHP read again after the RHP overwrote the final figures.
 *
 * Class: every `financial_statements` and `financial_data` figure two offer documents of one IPO
 * both print. Spec basis: data-sourcing-pull-model.md §1 document type order (OD-30).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
import { persistFilingExtraction } from '../../../src/services/filing-persister.js';
import type { FilingPersisterDeps } from '../../../src/services/filing-persister.js';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags.js';
import { DataConsolidationService } from '../../../src/services/data-consolidation-service.js';
import { DataConsolidationOrchestrator } from '../../../src/services/data-consolidation-orchestrator.js';

const IPO_ID = '11111111-2222-3333-4444-555555555555';
const f = (value: unknown) => ({ value, check: { passed: true } });
const extraction = (ebitda2024: number, ebitda2025: number) =>
  ({
    unit: 'MILLION',
    fiscal_years: [2025, 2024],
    fields: { ebitda_by_fy: f({ '2024': ebitda2024, '2025': ebitda2025 }) },
  }) as never;
const DRHP = extraction(394.8, 586.69);
const RHP = extraction(342.78, 536.26);

const stored = (fiscalYear: number, ebitda: string) => ({
  id: `row-${fiscalYear}`,
  ipoId: IPO_ID,
  fiscalYear,
  basis: 'RESTATED',
  unit: 'MILLION',
  revenue: null,
  totalIncome: null,
  ebitda,
  pat: null,
  netWorth: null,
  epsBasic: null,
  epsDiluted: null,
  opCashFlow: null,
  dscr: null,
  rentExpense: null,
});

const receiptsOf = (docType: string, documentId: string) =>
  ['2024:RESTATED', '2025:RESTATED'].map((rowKey) => ({
    rowKey,
    fieldName: 'ebitda',
    document: { documentId, docType, filingDate: null },
  }));

function makeDeps(args: {
  statements: ReturnType<typeof stored>[];
  receipts: ReturnType<typeof receiptsOf>;
  consolidator?: unknown;
}) {
  const upsert = vi.fn(async (row: unknown) => row);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Oswal Fixture Ltd', status: 'UPCOMING', registrar: null })),
    },
    financialStatements: { upsert, listByIpo: vi.fn(async () => args.statements) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    riskFactors: { replaceForIpo: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn() },
    financialData: { upsert: vi.fn() },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: vi.fn() },
    ocrPrecedence: {
      textReceipts: vi.fn(async () => []),
      documentRef: vi.fn(async () => null),
      storedDetails: vi.fn(async () => null),
      tableReceipts: vi.fn(async (_ipo: string, table: string) => (table === 'financial_statements' ? args.receipts : [])),
    },
    ...(args.consolidator ? { childRowConsolidator: args.consolidator } : {}),
  } as unknown as FilingPersisterDeps;
  const ebitdaByYear = () =>
    Object.fromEntries(upsert.mock.calls.map(([r]) => [(r as { fiscalYear: number }).fiscalYear, (r as { ebitda: string }).ebitda]));
  return { deps, ebitdaByYear };
}

const persist = (deps: FilingPersisterDeps, x: never, docType: 'DRHP' | 'RHP', documentId: string) =>
  persistFilingExtraction(IPO_ID, x, { docType, documentId, apply: true }, deps);

// Staging's flag set: consolidation and source tracking on for every IPO.
const flags = FEATURE_FLAGS as Record<string, unknown>;
const original = { ...flags };
beforeEach(() => {
  Object.assign(flags, {
    ENABLE_DATA_CONSOLIDATION: true,
    ENABLE_SOURCE_TRACKING: true,
    ENABLE_CONFLICT_DETECTION: true,
    SHADOW_MODE: false,
    SOURCE_TRACKING_PERCENTAGE: 100,
    CONFLICT_DETECTION_PERCENTAGE: 100,
    CONSOLIDATION_PERCENTAGE: 100,
  });
});
afterEach(() => {
  Object.assign(flags, original);
});

describe('consolidation off (production)', () => {
  it('a DRHP read again after the RHP keeps the RHP figures', async () => {
    flags.ENABLE_CHILD_TABLE_CONSOLIDATION = false;
    const s = makeDeps({ statements: [stored(2024, '342.78'), stored(2025, '536.26')], receipts: receiptsOf('RHP', 'rhp-1') });
    await persist(s.deps, DRHP, 'DRHP', 'drhp-1');
    expect(s.ebitdaByYear()).toEqual({ 2024: '342.78', 2025: '536.26' });
  });

  it('the RHP replaces the DRHP figures (control)', async () => {
    flags.ENABLE_CHILD_TABLE_CONSOLIDATION = false;
    const s = makeDeps({ statements: [stored(2024, '394.80'), stored(2025, '586.69')], receipts: receiptsOf('DRHP', 'drhp-1') });
    await persist(s.deps, RHP, 'RHP', 'rhp-1');
    expect(s.ebitdaByYear()).toEqual({ 2024: '342.78', 2025: '536.26' });
  });
});

describe('consolidation on (staging): the real consolidator, stored provenance with no document type', () => {
  const realConsolidator = () => {
    const at = new Date('2026-12-22T08:54:00Z');
    const fieldSources = {
      findByIPOId: vi.fn(async () =>
        [['2024:RESTATED', '394.80'], ['2025:RESTATED', '586.69']].map(([rowKey, value]) => ({
          ipoId: IPO_ID, tableName: 'financial_statements', rowKey, fieldName: 'ebitda', source: 'DRHP', value,
          confidence: 100, dataLineage: null, previousValue: null, previousSource: null, updatedAt: at, createdAt: at,
        }))
      ),
      findByField: vi.fn(async () => null),
      trackFieldUpdate: vi.fn(async () => ({})),
    };
    const conflicts = { logConflict: vi.fn(), upsertConflict: vi.fn(), autoResolveConverged: vi.fn(), findUnresolvedForIPO: vi.fn(async () => []) };
    const service = new DataConsolidationService(fieldSources as never, conflicts as never);
    const orchestrator = Object.create(DataConsolidationOrchestrator.prototype);
    orchestrator.consolidationService = service;
    return orchestrator;
  };

  for (const [name, receipts] of [['the DRHP left no receipt (its save failed)', []], ['the DRHP left a receipt', receiptsOf('DRHP', 'drhp-1')]] as const) {
    it(`the RHP replaces the DRHP figures when ${name}`, async () => {
      flags.ENABLE_CHILD_TABLE_CONSOLIDATION = true;
      const s = makeDeps({ statements: [stored(2024, '394.80'), stored(2025, '586.69')], receipts: [...receipts], consolidator: realConsolidator() });
      await persist(s.deps, RHP, 'RHP', 'rhp-1');
      expect(s.ebitdaByYear()).toEqual({ 2024: '342.78', 2025: '536.26' });
    });
  }
});
