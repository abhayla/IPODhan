/**
 * PR 2222 review B1 (E-1, §1.2.1, OD-269): a filing's allotment and listing dates are recorded
 * against the document and never written to `ipos`, even when the columns are blank.
 * Runs the REAL persister and the REAL `upsertIPO`; repositories are mocked and the consolidator
 * echoes what it is given (the worst case: every incoming value fills a blank).
 */
import { describe, it, expect, vi } from 'vitest';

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
  FEATURE_FLAGS: { ENABLE_DATA_CONSOLIDATION: true, ENABLE_SOURCE_TRACKING: true },
  shouldUseFeature: () => true,
}));
vi.mock('../../../src/services/data-consolidation-service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/services/data-consolidation-service.js')>()),
  DataConsolidationService: vi.fn().mockImplementation(() => ({ consolidateIPOData: consolidateMock })),
}));

import { FieldSourcesRepository } from '@ipodhan/shared/repositories/field-sources-repository';
import {
  persistFilingExtraction,
  type FilingExtraction,
  type FilingPersisterDeps,
} from '../../../src/services/filing-persister';

const IPO_ID = 'b3b1f4d7-1f3f-4c8a-8f1d-2e3f4a5b6c7d';

function makeStubFieldSourcesDb() {
  const returning = vi.fn().mockResolvedValue([{ id: 'row-1', rowKey: '' }]);
  const onConflictDoUpdate = vi.fn().mockReturnValue({ returning });
  const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
  const insert = vi.fn().mockReturnValue({ values });
  return { insert, select: vi.fn(), update: vi.fn(), delete: vi.fn(), execute: vi.fn() } as unknown as never;
}

const stubRedis = {
  get: vi.fn(),
  set: vi.fn(),
  setex: vi.fn(),
  del: vi.fn().mockResolvedValue(0),
  keys: vi.fn().mockResolvedValue([]),
} as unknown as never;

/** A price-band-ad extraction that prints a compliance officer (legit) AND an
 *  E-1 credit date (exchange-stated, must be refused on the document path). */
function priceBandAdWithE1Date(): FilingExtraction {
  const values: Record<string, unknown> = {
    headline_source: 'PRICE_BAND_AD',
    issue_price_type: 'BOOK_BUILDING',
    price_band_floor: 100,
    price_band_cap: 110,
    face_value: 10,
    lot_size: 100,
    compliance_officer: 'Jane Doe',
    credit_date: '2026-10-05',
  };
  const fields: FilingExtraction['fields'] = {};
  for (const [k, v] of Object.entries(values)) {
    fields[k] = { value: v, page: 0, check: { name: `${k}_check`, passed: true } };
  }
  return {
    doc_type: 'PRICE_BAND_AD',
    source_doc: 'price_band_ad.pdf',
    pages: 1,
    extraction_status: 'OK',
    unit: 'lakhs',
    fiscal_years: [2026, 2025, 2024],
    fields,
  };
}

function makeDeps(): FilingPersisterDeps {
  return {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID,
        companyName: 'Testcredit Limited',
        slug: 'testcredit-ltd',
        segment: 'MAINBOARD',
        offeringType: 'IPO',
        status: 'UPCOMING',
        listingExchanges: ['NSE'],
      })),
    },
    financialStatements: { upsert: vi.fn(async (r: unknown) => r), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn(async (r: unknown) => r) },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: vi.fn(async (r: unknown) => r) },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn(async (r: unknown) => r) },
    // The REAL guard, not a stub that swallows everything.
    fieldSources: (() => {
      const repo = new FieldSourcesRepository(makeStubFieldSourcesDb(), stubRedis);
      // No stored provenance for the compliance columns (OD-154 order guard reads it); the guard under test is the E-1 one.
      vi.spyOn(repo, 'findByField').mockResolvedValue(null as never);
      return repo;
    })(),
    ipoDetailsWriter: { upsert: vi.fn(async () => undefined) },
  } as unknown as FilingPersisterDeps;
}


describe('a filing timetable date never reaches ipos', () => {
  it('writes neither allotment nor listing date to blank columns, and files both receipts', async () => {
    const stored = {
      id: IPO_ID, companyName: 'Testcredit Limited', slug: 'testcredit-ltd', segment: 'MAINBOARD',
      offeringType: 'IPO', status: 'UPCOMING', listingExchanges: ['NSE'], allotmentDate: null, listingDate: null,
    };
    const update = vi.fn(async () => stored);
    const deps = makeDeps();
    deps.ipoRepository = {
      findById: vi.fn(async () => stored),
      findByNormalizedName: vi.fn(async () => stored),
      findBySlug: vi.fn(async () => stored),
      findByIsin: vi.fn(async () => null),
      findBySymbol: vi.fn(async () => null),
      update,
    } as never;
    const extraction = priceBandAdWithE1Date();
    for (const [k, value] of [['basis_of_allotment_date', '2027-01-04'], ['listing_date', '2027-01-07']]) {
      extraction.fields![k] = { value, page: 3, check: { name: `${k}_check`, passed: true } };
    }

    const summary = await persistFilingExtraction(
      IPO_ID, extraction, { docType: 'PRICE_BAND_AD', apply: true, documentId: 'doc-1' }, deps
    );

    expect(consolidateMock).toHaveBeenCalled();
    expect(update).toHaveBeenCalled();
    for (const call of update.mock.calls) {
      const written = (call as unknown[])[1] as Record<string, unknown>;
      expect(written.allotmentDate).toBeUndefined();
      expect(written.listingDate).toBeUndefined();
    }
    const receipts = JSON.stringify(summary);
    expect(receipts).toContain('allotmentDate');
    expect(receipts).toContain('listingDate');
  });
});
