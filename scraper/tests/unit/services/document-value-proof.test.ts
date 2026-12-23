// E-W12-doc-merge-evidence: a value read from an offer document keeps its quote and page on the document's
// own record (document_field_receipts), and the field walk hands them to the merge write, so a wrong one can
// be found and refused. Class: every `ipos` / `ipo_details` / `financial_data` value the filing reader can
// quote, every document type, every IPO the walk answers from a document.
// Fixture: the Annu Projects prospectus cover, pdfplumber text verbatim (tests/fixtures/annu-prospectus-cover-pages.json).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/services/data-persister.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  upsertIPO: vi.fn(async () => 'ipo-id'),
  recordDocumentSourceHints: vi.fn(async () => undefined),
}));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../../src/services/step-ledger-recorders.js', () => ({ recordDiscoverySteps: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../../src/config/feature-flags.js', () => ({
  FEATURE_FLAGS: {
    ENABLE_SOURCE_TRACKING: false, ENABLE_CONFLICT_DETECTION: false, ENABLE_DATA_CONSOLIDATION: true,
    SHADOW_MODE: false, DEBUG_DATA_FLOW: false, ENABLE_EARLY_DETECTION: false, SOURCE_TRACKING_PERCENTAGE: 100,
    CONFLICT_DETECTION_PERCENTAGE: 0, CONSOLIDATION_PERCENTAGE: 100, MAX_CONFLICTS_PER_IPO: 50,
    SOURCE_TRACKING_BATCH_SIZE: 100, ENABLED_SCRAPERS: [], ENABLED_IPO_IDS: [],
  },
  shouldUseFeature: () => true,
  getFeatureStatus: vi.fn(),
  validateFeatureFlags: vi.fn(),
}));

import { persistFilingExtraction, type FilingExtraction, type FilingPersisterDeps, type ReceiptField } from '../../../src/services/filing-persister.js';
import { buildDocFetcher, type DocFetcherDeps } from '../../../src/services/field-plan-walk-doc-fetcher.js';
import { walkFieldPlanForIPO, type FieldFetcher, type FieldPlanWalkDeps } from '../../../src/services/field-plan-walk.js';
import { DataConsolidationOrchestrator } from '../../../src/services/data-consolidation-orchestrator.js';

const PAGES = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../fixtures/annu-prospectus-cover-pages.json', import.meta.url)), 'utf8')
).page_texts as Array<[number, string]>;
const IPO_ID = '00000000-0000-4000-8000-000000000c12';
const DOC_ID = '00000000-0000-4000-8000-000000000c13';
const CIN = 'U45201DL2003PLC120995';

const field = (value: unknown, page = 0) =>
  ({ value, page, check: { name: 'c', passed: true }, state: 'VALUE', source_text: 'TEXT' });

function annu(): FilingExtraction {
  return {
    doc_type: 'PROSPECTUS', source_doc: 'annu-prospectus.pdf', pages: 500, extraction_status: 'OK', unit: 'millions',
    page_texts: PAGES,
    fields: {
      unit: field('millions'),
      cin: field(CIN),
      face_value: field(10),
      total_offer_amount_at_cap: field(1750.62),
      registrar_name: field('Bigshare Services Private Limited'),
    },
  } as unknown as FilingExtraction;
}

const persisterDeps = (): FilingPersisterDeps =>
  ({
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID, companyName: 'Annu Projects Limited', slug: 'annu-projects-ltd', segment: 'MAINBOARD',
        offeringType: 'IPO', status: 'CLOSED', listingExchanges: [],
      })),
    },
    ipoDetailsWriter: { upsert: vi.fn(async () => undefined), insertIfMissing: vi.fn(async () => false) },
    financialStatements: { upsert: vi.fn(async (r: unknown) => r), listByIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn(async (r: unknown) => r) },
    ipoValuation: { upsert: vi.fn(async (r: unknown) => r) },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: vi.fn(async (r: unknown) => r) },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    riskFactors: { replaceForIpo: vi.fn(async () => []) },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn(async () => ({})) },
    documentFilingDateWriter: { setFilingDate: vi.fn(async () => 1) },
  }) as unknown as FilingPersisterDeps;

const receiptOf = (rs: ReceiptField[] | undefined, table: string, name: string) =>
  (rs ?? []).find((r) => r.tableName === table && r.fieldName === name);

describe('the filing writer records the quote and page with each value (Annu prospectus)', () => {
  it('quotes the printed line and the page the reader turns to', async () => {
    const summary = await persistFilingExtraction(IPO_ID, annu(), { docType: 'PROSPECTUS', apply: true, documentId: DOC_ID }, persisterDeps());
    const cin = receiptOf(summary.receipt_fields, 'ipos', 'cin')!;
    expect(cin.quote).toContain(CIN);
    expect(cin.page).toBe(1);
    const face = receiptOf(summary.receipt_fields, 'ipo_details', 'faceValue')!;
    expect(face.quote).toMatch(/10/);
    expect(face.page).toBe(1);
  });

  it('a calculated value (issue size) records the quoted figure it was calculated from', async () => {
    const summary = await persistFilingExtraction(IPO_ID, annu(), { docType: 'PROSPECTUS', apply: true, documentId: DOC_ID }, persisterDeps());
    const size = receiptOf(summary.receipt_fields, 'ipos', 'issueSize')!;
    expect(size.value).toBe('1750620000');
    expect(size.derivedFrom?.scale).toBe(1_000_000);
    expect(size.derivedFrom?.inputs[0]).toMatchObject({ value: 1750.62, page: 1 });
    expect(size.derivedFrom?.inputs[0].quote).toContain('1,750.62');
  });

  it('a value no line of its page prints gets no quote, never a made-up one', async () => {
    const summary = await persistFilingExtraction(IPO_ID, annu(), { docType: 'PROSPECTUS', apply: true, documentId: DOC_ID }, persisterDeps());
    const registrar = receiptOf(summary.receipt_fields, 'ipos', 'registrar')!;
    expect(registrar.quote ?? null).toBeNull();
    expect(registrar.page ?? null).toBeNull();
  });
});

const PROOF = { quote: `CORPORATE IDENTITY NUMBER: ${CIN}`, page: 1 };

function fetcherDeps(proofValue: string): DocFetcherDeps {
  const receipts = new Map([[DOC_ID, new Map([['ipos||cin', CIN]])]]);
  return {
    fieldSources: { findByField: vi.fn(async () => ({ source: 'CHITTORGARH', dataLineage: {} })) },
    ipoRepository: { findById: vi.fn(async () => ({ id: IPO_ID, cin: 'U00000DL2003PLC000000' })) },
    documentRepository: { findByIPO: vi.fn(async () => [{ id: DOC_ID, type: 'PROSPECTUS', extractionStatus: 'COMPLETED', isActive: true, sha256: 'e'.repeat(64), filingDate: '2026-08-29' }]) },
    manifestDocumentType: () => 'PROSPECTUS',
    isDocCapable: () => true,
    ipoDetailsReader: { findByIpoId: vi.fn(async () => ({})) },
    receiptReader: vi.fn(async () => receipts),
    receiptMarkReader: vi.fn(async () => 'TEXT'),
    receiptProofReader: vi.fn(async () => ({ value: proofValue, proof: PROOF })),
  } as unknown as DocFetcherDeps;
}

describe('the DOC answer carries the receipt quote and page', () => {
  it('attaches the proof of the document the answer credits', async () => {
    const a: any = await buildDocFetcher(fetcherDeps(CIN))(IPO_ID, 'ipos', '', 'cin', { ranks: ['DOC', 'CHITTORGARH'] });
    expect(a.outcome).toBe('SUPPLIED');
    expect(a.value).toBe(CIN);
    expect(a.proof).toEqual(PROOF);
  });

  it('a proof recorded for a different value is not attached', async () => {
    const a: any = await buildDocFetcher(fetcherDeps('U99999DL2003PLC999999'))(IPO_ID, 'ipos', '', 'cin', { ranks: ['DOC', 'CHITTORGARH'] });
    expect(a.outcome).toBe('SUPPLIED');
    expect(a.proof).toBeUndefined();
  });
});

describe('the walk passes the quote and page to the merge write', () => {
  it('the ipos update carries claim.evidence for the field it writes', async () => {
    const stored = {
      id: IPO_ID, slug: 'annu-projects-ltd', companyName: 'Annu Projects Limited', symbol: 'ANNU', offeringType: 'IPO',
      openDate: '2026-08-20', segment: 'MAINBOARD', status: 'CLOSED', listingExchanges: ['NSE', 'BSE'],
    };
    const update = vi.fn(async () => ({ dropped: [], gateDropped: [], ipo: stored }));
    const ipoRepository = { findById: vi.fn(async () => stored), findByIdUncached: vi.fn(async () => stored), updateReportingHolds: update, create: vi.fn() };
    const orchestrator = new DataConsolidationOrchestrator(
      ipoRepository as any, { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn(async () => ({})), findByIPOId: vi.fn(async () => []) } as any, {} as any, null, undefined,
      { recordFailure: vi.fn(async () => ({})), markResolved: vi.fn(async () => 0) } as any
    );
    const queue: unknown[] = [{
      id: 'plan-c12', ipoId: IPO_ID, tableName: 'ipos', rowKey: '', fieldName: 'cin', rank1Source: 'DOC', rank2Source: 'CHITTORGARH',
      rank3Source: null, state: 'PENDING', chosenSource: null, chosenRank: null, attempts: 0, claimToken: 'tok', manifestVersion: 2,
      policyOrigin: 'registry:2', reopenedUnderPolicy: null,
    }];
    const deps = {
      fieldPlanRepository: {
        claimNextDueField: vi.fn(async () => queue.shift() ?? null),
        recordOutcome: vi.fn(async () => ({ written: true })),
        releaseClaimUnrecorded: vi.fn(async () => ({ released: true })),
        restoreSettledAfterReopen: vi.fn(async () => ({ restored: true })),
      },
      orchestrator,
      sourceFetchers: {
        DOC: (async () => ({ outcome: 'SUPPLIED', value: CIN, documentId: DOC_ID, documentType: 'PROSPECTUS', proof: PROOF })) as FieldFetcher,
      },
      ipoRepository,
      resolvePolicy: () => ({ ranks: ['DOC', 'CHITTORGARH'], documentType: 'PROSPECTUS', origin: { kind: 'registry', version: 2 }, na: false, incapable: {} }),
      logAdminConflict: vi.fn(async () => undefined),
    } as unknown as FieldPlanWalkDeps;

    await walkFieldPlanForIPO(IPO_ID, deps, { deadlineMs: 1_000_000, now: () => 0 });

    expect(update).toHaveBeenCalledTimes(1);
    const options = (update.mock.calls[0] as any)[2];
    expect(options.claim).toMatchObject({ source: 'DRHP', evidence: { cin: PROOF } });
  });
});
