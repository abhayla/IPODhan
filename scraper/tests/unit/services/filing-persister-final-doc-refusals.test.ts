/**
 * Warnings W6 and W7 of review 20261223-R-PR2040-3 (row E-doc-draft-fills-refused-final): a value the
 * final document was refused left no record, so the draft filled the empty column; a cleared draft table
 * of risk factors or price ranges left no failure row, so the nightly list missed it.
 *
 * Class: every `ipos` / `ipo_details` column an RHP or prospectus read and was refused, and every draft
 * list table a final document clears. Spec basis: data-sourcing-pull-model.md §1 document type order
 * (OD-30); an uncertain value is blank.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { upsertIPOMock } = vi.hoisted(() => ({ upsertIPOMock: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: upsertIPOMock }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { DOOR_GROUPS, ENFORCE_FLAG_BY_GROUP, resetShadowCounters } from '@ipodhan/shared/write-path';
import { persistFilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister.js';
import { buildDocFetcher, type DocFetcherDeps } from '../../../src/services/field-plan-walk-doc-fetcher.js';
import { EXTRACTOR_VERSION } from '../../../src/services/filing-auto-persist.js';
import { refusedByFinalDocument } from '../../../src/services/final-document-refusals.js';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags.js';

const IPO_ID = '11111111-2222-3333-4444-555555555555';
const f = (value: unknown, passed = true) => ({ value: passed ? value : null, check: { passed }, state: passed ? 'VALUE' : 'MISSED' });
const extraction = (fields: Record<string, unknown>) => ({ unit: 'LAKH', fiscal_years: [2025, 2024, 2023], fields }) as never;

interface Failure {
  tableName: string;
  fieldName: string;
  rowKey: string;
  documentId: string | null;
  ruleId: string;
  extractedValue: string | null;
  cause: string;
  resolvedAt: Date | null;
}

function makeDeps(opts: { receipts?: unknown[] } = {}) {
  const failures: Failure[] = [];
  const detailsUpsert = vi.fn(async () => undefined);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID, companyName: 'Fixture Ltd', slug: 'fixture-ltd', segment: 'MAINBOARD', offeringType: 'IPO',
        status: 'UPCOMING', listingExchanges: ['BSE'], lotSize: null, faceValue: null, registrar: null,
      })),
    },
    financialStatements: { upsert: vi.fn(async (r: unknown) => r), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    riskFactors: { replaceForIpo: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn(), removeDraftDocumentRows: vi.fn() },
    financialData: { upsert: vi.fn() },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: detailsUpsert },
    ocrPrecedence: {
      textReceipts: vi.fn(async () => []),
      documentRef: vi.fn(async () => null),
      storedDetails: vi.fn(async () => null),
      finalDocumentRead: vi.fn(async () => true),
      tableReceipts: vi.fn(async () => opts.receipts ?? []),
    },
    fieldExtractionFailures: {
      recordFailure: vi.fn(async (r: Omit<Failure, 'resolvedAt'>) => void failures.push({ ...r, resolvedAt: null })),
      markResolved: vi.fn(async (_i: string, t: string, n: string) => {
        for (const x of failures) if (x.tableName === t && x.fieldName === n) x.resolvedAt = new Date();
        return 1;
      }),
      findUnresolvedForIPO: vi.fn(async () => failures.filter((x) => !x.resolvedAt)),
    },
  } as unknown as FilingPersisterDeps;
  const open = () => failures.filter((x) => !x.resolvedAt).map((x) => `${x.tableName}.${x.fieldName}:${x.ruleId}`);
  const blocked = () => [...refusedByFinalDocument(failures.filter((x) => !x.resolvedAt))];
  return { deps, failures, open, blocked, detailsUpsert };
}

const persist = (s: ReturnType<typeof makeDeps>, x: never, docType: 'DRHP' | 'RHP' | 'PROSPECTUS') =>
  persistFilingExtraction(IPO_ID, x, { docType, documentId: `${docType}-1`, apply: true }, s.deps);

const written = (column: string) =>
  upsertIPOMock.mock.calls.map((c) => (c as unknown[])[1] as Record<string, unknown>).filter((p) => p[column] !== undefined);

const flags = FEATURE_FLAGS as Record<string, unknown>;
const original = { ...flags };
beforeEach(() => {
  flags.ENABLE_CHILD_TABLE_CONSOLIDATION = false;
  upsertIPOMock.mockClear();
  resetShadowCounters();
});
afterEach(() => {
  Object.assign(flags, original);
  for (const g of DOOR_GROUPS) delete process.env[ENFORCE_FLAG_BY_GROUP[g]];
});

describe('a value the final document was refused', () => {
  it('ipos, field rule (face value 0): recorded, and a draft read afterwards does not fill it', async () => {
    const s = makeDeps();
    await persist(s, extraction({ face_value: f(0) }), 'RHP');
    expect(s.blocked()).toContain('ipos.faceValue');
    expect(s.failures[0]).toMatchObject({ documentId: 'RHP-1', extractedValue: '0' });
    expect(s.failures[0].cause).toMatch(/^RHP: .*rules/);

    await persist(s, extraction({ face_value: f(10), lot_size: f(1200) }), 'DRHP');
    expect(written('faceValue')).toEqual([]);
    expect(written('lotSize').length).toBe(1);
    // The draft printing a value never closes what the final document was refused.
    expect(s.blocked()).toContain('ipos.faceValue');
  });

  it('ipos, write gate in enforce: recorded, and the draft is blocked', async () => {
    for (const g of DOOR_GROUPS) {
      process.env[ENFORCE_FLAG_BY_GROUP[g]] = 'enforce';
      if (g === 'documents') break;
    }
    const s = makeDeps();
    await persist(s, extraction({ lot_size: f(1200) }), 'RHP');
    expect(s.blocked()).toContain('ipos.lotSize');
    for (const g of DOOR_GROUPS) delete process.env[ENFORCE_FLAG_BY_GROUP[g]];
    upsertIPOMock.mockClear();
    await persist(s, extraction({ lot_size: f(1300) }), 'DRHP');
    expect(written('lotSize')).toEqual([]);
  });

  it('ipo_details, too long for its column: recorded, and the draft is blocked', async () => {
    const s = makeDeps();
    await persist(s, extraction({ company_phone: f('9'.repeat(60)) }), 'PROSPECTUS');
    expect(s.blocked()).toContain('ipo_details.companyPhone');
    await persist(s, extraction({ company_phone: f('022 1234 5678') }), 'DRHP');
    for (const call of s.detailsUpsert.mock.calls) {
      expect((call as unknown[]).some((a) => (a as Record<string, unknown>)?.companyPhone !== undefined)).toBe(false);
    }
  });

  it('a later final read that gives the value closes the record', async () => {
    const s = makeDeps();
    await persist(s, extraction({ face_value: f(0) }), 'RHP');
    await persist(s, extraction({ face_value: f(10) }), 'PROSPECTUS');
    expect(s.blocked()).toEqual([]);
  });

  it("a refused draft value blocks nothing, and does not stand in for the final document's (control)", async () => {
    const s = makeDeps();
    await persist(s, extraction({ face_value: f(0) }), 'DRHP');
    expect(s.blocked()).toEqual([]);
    await persist(s, extraction({ face_value: f(0) }), 'RHP');
    expect(s.blocked()).toContain('ipos.faceValue');
  });

  it('statement row: a refused final EPS does not leave the draft EPS beside the final revenue', async () => {
    const receipts = ['revenue', 'pat', 'epsBasic'].map((fieldName) => ({
      rowKey: '2025:RESTATED', fieldName, value: { revenue: '100', pat: '10', epsBasic: '5' }[fieldName],
      document: { documentId: 'DRHP-1', docType: 'DRHP', filingDate: null },
    }));
    const stored = {
      id: 'r', ipoId: IPO_ID, fiscalYear: 2025, basis: 'RESTATED', unit: 'LAKH', revenue: '100', totalIncome: null,
      ebitda: null, pat: '10', netWorth: null, epsBasic: '5', epsDiluted: null, opCashFlow: null, dscr: null, rentExpense: null,
    };
    const s = makeDeps({ receipts });
    const upsert = vi.fn(async (r: unknown) => r);
    (s.deps as unknown as { financialStatements: unknown }).financialStatements = { upsert, listByIpo: vi.fn(async () => [stored]) };
    await persist(s, extraction({ revenue_by_fy: f({ '2025': 120 }), pat_by_fy: f({ '2025': 12 }), eps_basic_by_fy: f(null, false) }), 'RHP');
    expect(upsert.mock.calls.at(-1)![0]).toMatchObject({ revenue: '120', pat: '12', epsBasic: null });
  });
});

/** The record `Emitter.refuse` / a failed `put` writes (extract_filing.py). */
const readerRefused = (refused_value: unknown) => ({
  value: null, page: null, state: 'REFUSED', refused_value, check: { name: 'rule', passed: false, detail: 'rejected' },
});

const detailWrites = (s: ReturnType<typeof makeDeps>, column: string) =>
  s.detailsUpsert.mock.calls.flatMap((c) => (c as unknown[]).filter((a) => (a as Record<string, unknown>)?.[column] !== undefined));

describe('a value the reader itself refused', () => {
  it('face value and compliance officer: recorded, and the draft writes neither, in either table', async () => {
    const s = makeDeps();
    await persist(s, extraction({ face_value: readerRefused(7), compliance_officer: readerRefused('Page 12') }), 'RHP');
    expect(s.blocked()).toEqual(expect.arrayContaining(['ipos.faceValue', 'ipo_details.faceValue', 'ipo_details.complianceOfficer']));
    await persist(s, extraction({ face_value: f(10), compliance_officer: f('A Person') }), 'DRHP');
    expect(written('faceValue')).toEqual([]);
    expect(detailWrites(s, 'faceValue')).toEqual([]);
    expect(detailWrites(s, 'complianceOfficer')).toEqual([]);
  });

  it('a miss is not a refusal (control)', async () => {
    const s = makeDeps();
    await persist(s, extraction({ face_value: { value: null, state: 'MISSED', check: { passed: false } } }), 'RHP');
    expect(s.blocked()).toEqual([]);
  });
});

describe('every leg and copy of a refused figure', () => {
  const blockedAfter = async (rhp: never, draft: never, column: string) => {
    const s = makeDeps();
    await persist(s, rhp, 'RHP');
    await persist(s, draft, 'DRHP');
    expect(detailWrites(s, column)).toEqual([]);
  };
  const draftLegs = extraction({ fresh_issue_amount: f(100), ofs_amount: f(50) });

  it.each(['freshIssue', 'ofsIssue'])('no usable unit: the draft does not write %s', async (column) => {
    await blockedAfter({ ...(extraction({ fresh_issue_amount: f(100), ofs_amount: f(50) }) as object), unit: null } as never, draftLegs, column);
  });

  it.each(['freshIssue', 'ofsIssue'])('fresh/OFS check failed with OFS as a share count: the draft does not write %s', async (column) => {
    await blockedAfter(extraction({ fresh_issue_amount: f(100), ofs_shares: f(5000000), total_offer_amount_at_cap: f(101), price_band_cap: f(200) }), draftLegs, column);
  });

  it('a refused face value is not copied into ipo_details by the same document', async () => {
    const s = makeDeps();
    await persist(s, extraction({ face_value: f(0) }), 'RHP');
    expect(detailWrites(s, 'faceValue')).toEqual([]);
  });

  it('issue type: a conflicting final cover is recorded and the draft is blocked', async () => {
    await blockedAfter(
      extraction({ issue_price_type: f('FIXED_PRICE'), book_building_regulation: f('6(1)') }),
      extraction({ issue_price_type: f('BOOK_BUILDING') }),
      'issueType'
    );
  });

  it('company website: a refused final host is recorded and the draft does not write it', async () => {
    const s = makeDeps();
    await persist(s, extraction({ company_website: f('http://localhost') }), 'RHP');
    expect(s.blocked()).toContain('ipos.companyWebsite');
    const summary = await persist(s, extraction({ company_website: f('https://example.com') }), 'DRHP');
    expect(summary.ipos_fields).not.toContain('companyWebsite');
  });
});

describe('a draft list table a final document clears', () => {
  const draftOnly = [{ rowKey: 'x', fieldName: 'waca', document: { documentId: 'DRHP-1', docType: 'DRHP', filingDate: null } }];

  it('risk factors: a failure row for the nightly list', async () => {
    const s = makeDeps({ receipts: draftOnly });
    await persist(s, extraction({ risk_factors: f(null, false) }), 'RHP');
    expect(s.open()).toContain('ipo_risk_factors.heading:EXTRACTION_FAILED');
  });

  it('price ranges paid by promoters: a failure row for the nightly list', async () => {
    const s = makeDeps({ receipts: draftOnly });
    await persist(s, extraction({ waca_last_1y: f(null, false) }), 'RHP');
    expect(s.open()).toContain('promoter_acquisition_ranges.waca:EXTRACTION_FAILED');
  });
});

describe('the field-plan walk', () => {
  const DOCS = [
    { id: 'drhp', type: 'DRHP', extractionStatus: 'COMPLETED', isActive: true, sha256: 'd'.repeat(64), filingDate: null },
    { id: 'rhp', type: 'RHP', extractionStatus: 'COMPLETED', isActive: true, sha256: 'e'.repeat(64), filingDate: '2026-09-24' },
  ];
  const walkDeps = (o: { receiptFrom: string; refused: boolean; owner?: string }): DocFetcherDeps => ({
    fieldSources: { findByField: vi.fn().mockResolvedValue(o.owner ? { source: o.owner, dataLineage: {} } : null) } as never,
    ipoRepository: { findById: vi.fn().mockResolvedValue({ id: IPO_ID, companyDescription: o.owner ? 'Website text' : null }) } as never,
    documentRepository: { findByIPO: vi.fn().mockResolvedValue(DOCS) } as never,
    manifestDocumentType: () => 'RHP',
    isDocCapable: () => true,
    ipoDetailsReader: { findByIpoId: vi.fn().mockResolvedValue({ issueType: 'BOOK_BUILDING', faceValue: null }) } as never,
    receiptReader: vi.fn().mockResolvedValue(new Map([[o.receiptFrom, new Map([['ipos||companyDescription', 'Draft text']])]])),
    receiptMarkReader: vi.fn().mockResolvedValue('TEXT'),
    recordedVersionReader: vi.fn(async () => new Map(DOCS.map((d) => [d.id, EXTRACTOR_VERSION]))),
    openFailuresReader: vi.fn(async () =>
      o.refused ? [{ tableName: 'ipos', fieldName: 'companyDescription', ruleId: 'DOC_CHECK:about', documentId: 'rhp', cause: 'RHP: rejected' }] : []
    ),
  });
  const ask = (d: DocFetcherDeps) =>
    buildDocFetcher(d)(IPO_ID, 'ipos', '', 'company_description', { ranks: ['DOC', 'CHITTORGARH'] } as never);

  it('does not fill a refused column from the draft', async () => {
    const a = await ask(walkDeps({ receiptFrom: 'drhp', refused: true }));
    expect(a).toMatchObject({ outcome: 'CHECK_FAILED' });
    expect((a as { reason: string }).reason).toMatch(/final document was refused/);
  });

  it('does not replace a website value with the draft value either', async () => {
    const a = await ask(walkDeps({ receiptFrom: 'drhp', refused: true, owner: 'CHITTORGARH' }));
    expect(a).toMatchObject({ outcome: 'CHECK_FAILED' });
  });

  it('fills it from the draft when nothing was refused (control)', async () => {
    const a = await ask(walkDeps({ receiptFrom: 'drhp', refused: false }));
    expect(a).toMatchObject({ outcome: 'SUPPLIED', value: 'Draft text' });
  });

  it('still fills it from the final document', async () => {
    const a = await ask(walkDeps({ receiptFrom: 'rhp', refused: true }));
    expect(a).toMatchObject({ outcome: 'SUPPLIED', documentType: 'RHP' });
  });
});
