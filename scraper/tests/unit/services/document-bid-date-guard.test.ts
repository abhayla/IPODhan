/**
 * OD-342 (row E-reread-overwrites-dates): an offer document re-read put the original bid dates over
 * revised ones on closed and listed IPOs. Values are the ones measured on production, 25 Dec 2026.
 * Runs the REAL consolidator and the REAL persister.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { consolidateMock } = vi.hoisted(() => ({
  consolidateMock: vi.fn(async (input: { incomingData: Record<string, unknown> }) => ({
    consolidatedData: { ...input.incomingData },
    conflicts: [],
    fieldResults: [],
    conflictsDetected: 0,
    conflictsBySeverity: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 },
    fieldsUpdated: Object.keys(input.incomingData),
  })),
}));

vi.mock('@ipodhan/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ipodhan/shared')>()),
  db: {},
  getRedisClient: () => ({}),
}));
vi.mock('@ipodhan/shared/repositories', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ipodhan/shared/repositories')>()),
  FieldSourcesRepository: vi.fn().mockImplementation(() => ({
    bulkTrackFieldUpdates: vi.fn().mockResolvedValue(1),
    findByField: vi.fn().mockResolvedValue(null),
    findByIPOId: vi.fn().mockResolvedValue([{ id: 'fs', fieldName: 'status', source: 'NSE' }]),
  })),
  DataConflictsRepository: vi.fn().mockImplementation(() => ({})),
  RegistrarRepository: vi.fn().mockImplementation(() => ({ findAll: vi.fn().mockResolvedValue([]) })),
}));
vi.mock('../../../src/config/feature-flags.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/config/feature-flags.js')>()),
  FEATURE_FLAGS: { ENABLE_DATA_CONSOLIDATION: true, ENABLE_SOURCE_TRACKING: true, ENABLE_CONFLICT_DETECTION: true },
  shouldUseFeature: () => true,
}));
vi.mock('../../../src/services/data-consolidation-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/services/data-consolidation-service.js')>();
  return {
    ...actual,
    // The persister tests read what reaches the consolidator; the consolidator tests use the real class.
    RealDataConsolidationService: actual.DataConsolidationService,
    DataConsolidationService: vi.fn().mockImplementation(() => ({ consolidateIPOData: consolidateMock })),
  };
});

import * as consolidation from '../../../src/services/data-consolidation-service.js';
import { persistFilingExtraction, type FilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister';

const Service = (consolidation as unknown as { RealDataConsolidationService: typeof consolidation.DataConsolidationService })
  .RealDataConsolidationService;
const IPO_ID = 'b3b1f4d7-1f3f-4c8a-8f1d-2e3f4a5b6c7d';

async function consolidate(args: {
  field: string; stored: string | null; holder?: string; incoming: string; docType?: string; status?: string; viaLineage?: boolean;
}) {
  const fieldSources = {
    findByIPOId: vi.fn().mockResolvedValue(
      args.holder ? [{ tableName: 'ipos', fieldName: args.field, source: args.holder, value: args.stored, updatedAt: new Date('2026-12-20T00:00:00Z') }] : []
    ),
    trackFieldUpdate: vi.fn(),
    findByField: vi.fn(),
  };
  const conflicts = { logConflict: vi.fn(), upsertConflict: vi.fn().mockResolvedValue({}), autoResolveConverged: vi.fn(), findUnresolvedForIPO: vi.fn() };
  const result = await new Service(fieldSources as never, conflicts as never).consolidateIPOData({
    ipoId: IPO_ID,
    tableName: 'ipos',
    incomingData: { [args.field]: args.incoming },
    source: 'DRHP',
    // upsertIPO names the document only in its lineage, never as docType (data-persister.ts).
    ...(args.viaLineage ? { incomingLineage: { method: 'filing', docType: args.docType, documentId: 'doc-1' } } : { docType: args.docType ?? 'RHP' }),
    confidence: 95,
    existingData: { status: args.status ?? 'LISTED', segment: 'SME', [args.field]: args.stored },
    scrapedAt: new Date('2026-12-24T21:03:22Z'),
  });
  return result.fieldResults.find((f) => f.fieldName === args.field)!.finalValue;
}

describe('consolidator: a document never replaces a bid date another source holds', () => {
  it.each([
    ['Dhanwel open', 'openDate', '2026-08-19', '2026-06-24'],
    ['Dhanwel close', 'closeDate', '2026-08-21', '2026-06-29'],
    ['Shree TNB open', 'openDate', '2026-09-28', '2026-09-25'],
    ['Shree TNB close', 'closeDate', '2026-10-05', '2026-09-29'],
    ['G.V. close', 'closeDate', '2026-08-07', '2026-08-04'],
    ['allotment', 'allotmentDate', '2026-08-24', '2026-07-01'],
    ['listing', 'listingDate', '2026-08-26', '2026-07-03'],
  ])('%s keeps the revised date on an RHP, DRHP or prospectus read, in every status', async (_n, field, stored, printed) => {
    for (const docType of ['RHP', 'DRHP', 'PROSPECTUS']) {
      for (const status of ['UPCOMING', 'OPEN', 'CLOSED', 'LISTED']) {
        expect(await consolidate({ field, stored, holder: 'CHITTORGARH', incoming: printed, docType, status })).toBe(stored);
      }
    }
  });

  it.each(['CHITTORGARH', 'MONEYCONTROL', 'NSE', 'BSE', 'ADMIN', undefined])('holder %s is kept, a later RHP date included', async (holder) => {
    expect(await consolidate({ field: 'closeDate', stored: '2026-08-07', holder, incoming: '2026-08-10' })).toBe('2026-08-07');
  });

  it('a newer advert with a LATER date keeps the effect it had: it replaces a website date on a closed IPO', async () => {
    expect(await consolidate({ field: 'closeDate', stored: '2026-08-04', holder: 'CHITTORGARH', incoming: '2026-08-07', docType: 'PRICE_BAND_AD', status: 'CLOSED' })).toBe('2026-08-07');
  });

  it('the same advert written through upsertIPO, which names the document only in the lineage', async () => {
    expect(await consolidate({ field: 'closeDate', stored: '2026-08-05', holder: 'CHITTORGARH', incoming: '2026-08-07', docType: 'PRICE_BAND_AD', status: 'CLOSED', viaLineage: true })).toBe('2026-08-07');
  });

  it('a re-read advert with an EARLIER (original) date is refused', async () => {
    expect(await consolidate({ field: 'closeDate', stored: '2026-08-07', holder: 'CHITTORGARH', incoming: '2026-08-04', docType: 'PRICE_BAND_AD', status: 'CLOSED' })).toBe('2026-08-07');
  });

  it('a blank date is still filled by a document', async () => {
    expect(await consolidate({ field: 'openDate', stored: null, incoming: '2026-12-28' })).toBe('2026-12-28');
  });

  it('the fallback write door refuses the same replacement', () => {
    const decision = consolidation.fallbackDoorMayReplaceStoredValue({
      fieldName: 'closeDate', holderSource: 'CHITTORGARH', incomingSource: 'DRHP', ipoId: IPO_ID, segment: 'SME',
      listingExchanges: ['BSE'], ipoStatus: 'LISTED', storedValue: '2026-08-07', incomingValue: '2026-08-04',
    });
    expect(decision.allowed).toBe(false);
  });
});

function extraction(docType: string, open: string, close: string): FilingExtraction {
  const fields: FilingExtraction['fields'] = {};
  for (const [k, value] of Object.entries({ headline_source: docType, open_date: open, close_date: close, compliance_officer: 'Jane Doe' })) {
    fields[k] = { value, page: 0, check: { name: `${k}_check`, passed: true } };
  }
  return { doc_type: docType, source_doc: 'doc.pdf', pages: 1, extraction_status: 'OK', unit: 'lakhs', fiscal_years: [2026], fields } as FilingExtraction;
}

async function persist(holder: string | null, stored: { openDate: string | null; closeDate: string | null }, ext: FilingExtraction) {
  const row = {
    id: IPO_ID, companyName: 'Dhanwel Hybrid Seeds Limited', slug: 'dhanwel-hybrid-seeds-ltd', segment: 'SME',
    offeringType: 'IPO', status: 'LISTED', listingExchanges: ['BSE'], ...stored,
  };
  const update = vi.fn(async () => row);
  const writer = () => vi.fn(async () => []);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => row), findByNormalizedName: vi.fn(async () => row), findBySlug: vi.fn(async () => row),
      findByIsin: vi.fn(async () => null), findBySymbol: vi.fn(async () => null), update,
    },
    financialStatements: { upsert: writer(), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: writer() },
    promoters: { replacePromoters: writer(), replaceAcquisitionRanges: writer() },
    intermediaries: { replaceForIpo: writer() },
    brlmTrackRecord: { upsert: writer() },
    peerCompanies: { replaceForIpo: writer() },
    financialData: { upsert: writer() },
    fieldSources: { trackFieldUpdate: vi.fn(async () => undefined), bulkTrackFieldUpdates: vi.fn(async () => 1), findByField: vi.fn(async (_i: string, _t: string, col: string) => (holder && col in stored ? { source: holder } : null)) },
    ipoDetailsWriter: { upsert: vi.fn(async () => undefined) },
  } as unknown as FilingPersisterDeps;
  await persistFilingExtraction(IPO_ID, ext, { docType: ext.doc_type as 'RHP', apply: true, documentId: 'doc-1' }, deps);
  const claimed = consolidateMock.mock.calls.map((c) => c[0] as { incomingData: Record<string, unknown>; contextFields?: string[] });
  return claimed.map((c) => Object.fromEntries(Object.entries(c.incomingData).filter(([k]) => !c.contextFields?.includes(k))));
}

describe('persister: a document does not even claim a bid date another source holds', () => {
  beforeEach(() => {
    consolidateMock.mockClear();
  });

  it('Dhanwel: the RHP read of 24-29 Jun claims neither date', async () => {
    const claims = await persist('CHITTORGARH', { openDate: '2026-08-19', closeDate: '2026-08-21' }, extraction('RHP', '2026-06-24', '2026-06-29'));
    for (const claim of claims) {
      expect(claim.openDate).toBeUndefined();
      expect(claim.closeDate).toBeUndefined();
    }
  });

  it('blank columns are still filled', async () => {
    const claims = await persist(null, { openDate: null, closeDate: null }, extraction('RHP', '2026-12-28', '2026-12-30'));
    expect(claims.some((c) => c.openDate === '2026-12-28' && c.closeDate === '2026-12-30')).toBe(true);
  });
});
