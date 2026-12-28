// implements: F-240 (#1500 point 3) -- spec data-sourcing-pull-model.md OD-161 ("the DOC fetcher reads a
// document's answer from its own record, never from who owns the stored value"), OD-96, OD-97, OD-91, §2.5;
// failure class #684 (the walk's write records the field_sources row).
// Class: every IPO x every DOC-readable field (ipos, ipo_details) whose column is EMPTY, has NO field_sources
// row, and whose COMPLETED family document holds a non-empty receipt. Staging 2026-10-03: 27 ipos rows on
// 26 IPOs (objectives 17, companyDescription 6, ...), all CHECK_FAILED NO_DOCUMENT_PROVENANCE before.
// Fixture: nityas-gems-and-jewellery-ltd ipos.objectives NULL; its RHP (2026-09-24) and DRHP (no filing date)
// receipts, verbatim from ipodhan_staging 2026-10-03 (mark NULL = read before OD-97's mark existed).
import { describe, it, expect, vi } from 'vitest';
import { buildDocFetcher, validateReceiptForEmptyColumn, type DocFetcherDeps } from '../../../src/services/field-plan-walk-doc-fetcher.js';
import { EXTRACTOR_VERSION } from '../../../src/services/filing-auto-persist.js';

const STALE_PBA_VERSION = 'extract_filing.py@2026-10-02'; // below PRICE_BAND_AD's floor (2026-10-04, #1477 glyph-slot fix)
import { walkFieldPlanForIPO, type FieldPlanWalkDeps } from '../../../src/services/field-plan-walk.js';

const IPO_ID = '00000000-0000-4000-8000-000000000240';
const RHP_ID = '00000000-0000-4000-8000-0000000240a1';
const DRHP_ID = '00000000-0000-4000-8000-0000000240a2';
const RHP2_ID = '00000000-0000-4000-8000-0000000240a3';
const RHP_OBJECTIVES =
  '[{"amount":70,"basis":"table","description":"Funding Working Capital requirements of our Company","sno":1},{"amount":null,"basis":"table","description":"General corporate purposes","sno":2}]';
const DRHP_OBJECTIVES =
  '[{"amount":70,"basis":"table","description":"Funding Working Capital requirements of our Company Upto","sno":1},{"amount":null,"basis":"table","description":"General corporate purposes","sno":2}]';
const DOCS = [
  { id: DRHP_ID, type: 'DRHP', extractionStatus: 'COMPLETED', isActive: true, sha256: 'd'.repeat(64), filingDate: null },
  { id: RHP_ID, type: 'RHP', extractionStatus: 'COMPLETED', isActive: true, sha256: 'e'.repeat(64), filingDate: '2026-09-24' },
];

type Over = {
  provenance?: { source: string; dataLineage: Record<string, unknown> } | null;
  stored?: Record<string, unknown>;
  receipts?: Array<[string, string, string | null]>;
  mark?: string | null;
  docs?: unknown[];
  versions?: Record<string, string | null>;
};

function deps(o: Over = {}): DocFetcherDeps {
  const receiptMap = new Map<string, Map<string, string | null>>();
  const rows = o.receipts ?? [
    [DRHP_ID, 'ipos||objectives', DRHP_OBJECTIVES],
    [RHP_ID, 'ipos||objectives', RHP_OBJECTIVES],
  ];
  for (const [docId, key, v] of rows) {
    if (!receiptMap.has(docId)) receiptMap.set(docId, new Map());
    receiptMap.get(docId)!.set(key, v);
  }
  return {
    fieldSources: { findByField: vi.fn().mockResolvedValue(o.provenance === undefined ? null : o.provenance) } as any,
    ipoRepository: { findById: vi.fn().mockResolvedValue({ id: IPO_ID, objectives: null, companyDescription: null, ...(o.stored ?? {}) }) } as any,
    documentRepository: { findByIPO: vi.fn().mockResolvedValue(o.docs ?? DOCS) } as any,
    manifestDocumentType: () => 'RHP',
    isDocCapable: () => true,
    ipoDetailsReader: { findByIpoId: vi.fn().mockResolvedValue({ issueType: 'BOOK_BUILDING', faceValue: null }) } as any,
    receiptReader: vi.fn().mockResolvedValue(receiptMap),
    receiptMarkReader: vi.fn().mockResolvedValue(o.mark === undefined ? null : o.mark),
    recordedVersionReader: vi.fn(async () => {
      const m = new Map<string, string | null>();
      for (const d of (o.docs ?? DOCS) as Array<{ id: string }>) m.set(d.id, EXTRACTOR_VERSION);
      for (const [id, v] of Object.entries(o.versions ?? {})) m.set(id, v);
      return m;
    }),
  };
}

describe('F-240 DOC answer for an EMPTY column with no provenance row -- the real fetcher', () => {
  it('nityas: objectives empty, no field_sources row, RHP receipt (mark unknown) -> SUPPLIED from the RHP, decoded to a list', async () => {
    const a: any = await buildDocFetcher(deps())(IPO_ID, 'ipos', '', 'objectives');
    expect(a.outcome).toBe('SUPPLIED');
    expect(a.value).toEqual(JSON.parse(RHP_OBJECTIVES));
    expect(a).toMatchObject({ documentId: RHP_ID, documentType: 'RHP', sha256: 'e'.repeat(64) });
    expect(a.credited).toBeUndefined();
    expect(a.adminListing).toBeUndefined();
  });

  it('mark TEXT -> SUPPLIED; text column (companyDescription) decodes to the string', async () => {
    const a: any = await buildDocFetcher(deps({ mark: 'TEXT', receipts: [[RHP_ID, 'ipos||companyDescription', 'Jewellery maker']] }))(
      IPO_ID, 'ipos', '', 'company_description'
    );
    expect(a).toMatchObject({ outcome: 'SUPPLIED', value: 'Jewellery maker', documentId: RHP_ID });
  });

  for (const mark of ['OCR', 'MIXED', 'WEIRD']) {
    it(`mark ${mark} -> column kept empty (CHECK_FAILED transient), no listing, never SUPPLIED`, async () => {
      const a: any = await buildDocFetcher(deps({ mark }))(IPO_ID, 'ipos', '', 'objectives');
      expect(a).toMatchObject({ outcome: 'CHECK_FAILED', transient: true, gap: 'NO_DOCUMENT_PROVENANCE' });
      expect(a.reason).toMatch(/not from a text page/);
      // Nothing is stored, so there is no conflict row: never a listing that names a document as the stored source.
      expect(a.adminListing).toBeUndefined();
    });
  }

  it('no receipt for the field -> unchanged answer (CHECK_FAILED NO_DOCUMENT_PROVENANCE, no listing)', async () => {
    const a: any = await buildDocFetcher(deps({ receipts: [[RHP_ID, 'ipos||faceValue', '10']] }))(IPO_ID, 'ipos', '', 'objectives');
    expect(a).toMatchObject({ outcome: 'CHECK_FAILED', gap: 'NO_DOCUMENT_PROVENANCE' });
    expect(a.reason).toMatch(/no document provenance/);
    expect(a.adminListing).toBeUndefined();
  });

  it('an empty-string receipt is no receipt -> unchanged answer', async () => {
    const a: any = await buildDocFetcher(deps({ receipts: [[RHP_ID, 'ipos||objectives', '']] }))(IPO_ID, 'ipos', '', 'objectives');
    expect(a.reason).toMatch(/no document provenance/);
  });

  it('receipt only from a document outside the family (OD-96) -> ignored, CHECK_FAILED transient, nothing written', async () => {
    const docs = [...DOCS, { id: 'pba', type: 'PRICE_BAND_AD', extractionStatus: 'COMPLETED', isActive: true, sha256: 'f'.repeat(64) }];
    const a: any = await buildDocFetcher(deps({ docs, receipts: [['pba', 'ipos||objectives', RHP_OBJECTIVES]] }))(IPO_ID, 'ipos', '', 'objectives');
    expect(a).toMatchObject({ outcome: 'CHECK_FAILED', transient: true });
    expect(a.reason).toMatch(/outside the RHP family/);
  });

  it('two RHPs printing different values that cannot be ordered (one has no filing date) -> AMBIGUOUS, nothing written', async () => {
    const docs = [...DOCS, { id: RHP2_ID, type: 'RHP', extractionStatus: 'COMPLETED', isActive: true, sha256: 'a'.repeat(64), filingDate: null }];
    const a: any = await buildDocFetcher(
      deps({ docs, receipts: [[RHP_ID, 'ipos||objectives', RHP_OBJECTIVES], [RHP2_ID, 'ipos||objectives', DRHP_OBJECTIVES]] })
    )(IPO_ID, 'ipos', '', 'objectives');
    expect(a).toMatchObject({ outcome: 'CHECK_FAILED', transient: true });
    expect(a.reason).toMatch(/^AMBIGUOUS/);
  });

  it('a better-ranked document that differs from a lower one (RHP over DRHP, real nityas pair) is not ambiguous', async () => {
    const a: any = await buildDocFetcher(deps())(IPO_ID, 'ipos', '', 'objectives');
    expect(a.documentType).toBe('RHP');
  });

  it('an old receipt with no table mark (the text-read table) is never written (OD-325)', async () => {
    const unmarked = JSON.stringify([{ sno: 1, description: 'Page', amount: 87 }]);
    const a: any = await buildDocFetcher(deps({ receipts: [[RHP_ID, 'ipos||objectives', unmarked]] }))(IPO_ID, 'ipos', '', 'objectives');
    expect(a.status).not.toBe('SUPPLIED');
  });

  it('a value that is not JSON for a jsonb column -> CHECK_FAILED, never SUPPLIED', async () => {
    const a: any = await buildDocFetcher(deps({ receipts: [[RHP_ID, 'ipos||objectives', '{broken']] }))(IPO_ID, 'ipos', '', 'objectives');
    expect(a).toMatchObject({ outcome: 'CHECK_FAILED', transient: true });
    expect(a.reason).toMatch(/fails the column type: not JSON/);
  });

  it('ipo_details: empty numeric column (face_value), TEXT receipt -> SUPPLIED as the numeric text drizzle stores', async () => {
    const a: any = await buildDocFetcher(deps({ mark: 'TEXT', receipts: [[RHP_ID, 'ipo_details||faceValue', '10']] }))(IPO_ID, 'ipo_details', '', 'face_value');
    expect(a).toMatchObject({ outcome: 'SUPPLIED', documentId: RHP_ID });
    expect(a.value).toBe('10');
  });

  it('ipos: empty integer column (lot_size), TEXT receipt -> SUPPLIED as a number', async () => {
    const a: any = await buildDocFetcher(deps({ mark: 'TEXT', receipts: [[RHP_ID, 'ipos||lotSize', '2400']] }))(IPO_ID, 'ipos', '', 'lot_size');
    expect(a).toMatchObject({ outcome: 'SUPPLIED', value: 2400 });
  });

  it('stored value with a website owner -> OD-161 path unchanged (equal credits, nothing written)', async () => {
    const a: any = await buildDocFetcher(
      deps({ provenance: { source: 'CHITTORGARH', dataLineage: {} }, stored: { objectives: JSON.parse(RHP_OBJECTIVES) } })
    )(IPO_ID, 'ipos', '', 'objectives', { ranks: ['DOC', 'CHITTORGARH'] });
    expect(a).toMatchObject({ outcome: 'SUPPLIED', value: null, credited: 'DOCUMENT_VALUE_STORED' });
  });

  it('empty column WITH a website provenance row -> not this path (today answer)', async () => {
    const a: any = await buildDocFetcher(deps({ provenance: { source: 'CHITTORGARH', dataLineage: {} } }))(IPO_ID, 'ipos', '', 'objectives', {
      ranks: ['DOC', 'CHITTORGARH'],
    });
    expect(a).toMatchObject({ outcome: 'CHECK_FAILED', gap: 'NO_DOCUMENT_PROVENANCE' });
    expect(a.reason).toMatch(/no document provenance/);
  });

  it('a stored value with no provenance row -> not this path (today answer)', async () => {
    const a: any = await buildDocFetcher(deps({ stored: { objectives: [{ sno: 1 }] } }))(IPO_ID, 'ipos', '', 'objectives');
    expect(a.reason).toMatch(/no document provenance/);
  });

  it('validateReceiptForEmptyColumn: json, text, unknown column and unknown table', () => {
    expect(validateReceiptForEmptyColumn('ipos', 'objectives', RHP_OBJECTIVES)).toEqual({ value: JSON.parse(RHP_OBJECTIVES) });
    expect(validateReceiptForEmptyColumn('ipos', 'companyDescription', ' Jewellery ')).toEqual({ value: 'Jewellery' });
    expect(validateReceiptForEmptyColumn('ipos', 'noSuchColumn', 'x')).toHaveProperty('refused');
    expect(validateReceiptForEmptyColumn('promoters', 'name', 'x')).toHaveProperty('refused');
    expect(validateReceiptForEmptyColumn('ipos', 'openDate', '2026-02-30')).toHaveProperty('refused');
    expect(validateReceiptForEmptyColumn('ipos', 'leadManagers', '["A Ltd"]')).toEqual({ value: ['A Ltd'] });
    expect(validateReceiptForEmptyColumn('ipos', 'leadManagers', '[""]')).toHaveProperty('refused');
  });

  // Tier A review probes: drizzle reports numeric/date as strings, so the column's SQL type decides.
  for (const [probe, table, field, camelField, receipt] of [
    ['P2', 'ipos', 'issue_size', 'issueSize', '1,234'],
    ['P3', 'ipos', 'issue_size', 'issueSize', '500 crore'],
    ['P5', 'ipos', 'issue_size', 'issueSize', '-5'],
    ['P7', 'ipos', 'open_date', 'openDate', '03 Oct 2026'],
    ['P14', 'ipos', 'objectives', 'objectives', '5'],
  ] as const) {
    it(`${probe}: ${table}.${field} receipt '${receipt}' fails the column type -> CHECK_FAILED with the reason, never SUPPLIED`, async () => {
      const a: any = await buildDocFetcher(deps({ mark: 'TEXT', receipts: [[RHP_ID, `${table}||${camelField}`, receipt]] }))(IPO_ID, table, '', field);
      expect(a).toMatchObject({ outcome: 'CHECK_FAILED', transient: true });
      expect(a.reason).toMatch(/fails the column type/);
    });
  }

  // Round 3: numeric(p,s) precision, positive-only size/price columns, plausible years.
  for (const [table, camelField, receipt, why] of [
    ['ipos', 'issueSize', '0', /positive-only/],
    ['ipos', 'issueSize', '0.00', /positive-only/],
    ['ipos', 'priceRangeMax', '0', /positive-only/],
    ['ipos', 'issueSize', '12345678901234567.5', /does not fit numeric\(18,2\)/],
    ['ipos', 'issueSize', '12.345', /does not fit numeric\(18,2\)/],
    ['ipos', 'gmpPercentageHistorical', '1234.5', /does not fit numeric\(5,2\)/],
    ['ipos', 'openDate', '1899-12-31', /calendar day/],
    ['ipos', 'openDate', '2101-01-01', /calendar day/],
  ] as const) {
    it(`validateReceiptForEmptyColumn refuses ${table}.${camelField} '${receipt}'`, () => {
      const r = validateReceiptForEmptyColumn(table, camelField, receipt) as { refused?: string };
      expect(r.refused).toMatch(why);
    });
  }

  it('in-range values pass: issue_size with 16 integer digits (numeric(18,2)), gmp % 999.99, open date 1900-01-01', () => {
    expect(validateReceiptForEmptyColumn('ipos', 'issueSize', '1234567890123456.67')).toEqual({ value: '1234567890123456.67' });
    expect(validateReceiptForEmptyColumn('ipos', 'gmpPercentageHistorical', '999.99')).toEqual({ value: '999.99' });
    expect(validateReceiptForEmptyColumn('ipos', 'openDate', '1900-01-01')).toEqual({ value: '1900-01-01' });
    expect(validateReceiptForEmptyColumn('ipos', 'subscriptionTotal', '0')).toEqual({ value: '0' });
  });

  it('numeric issue_size "500.5" and date open_date "2026-10-03" pass their column types', async () => {
    const a: any = await buildDocFetcher(deps({ mark: 'TEXT', receipts: [[RHP_ID, 'ipos||issueSize', '500.5']] }))(IPO_ID, 'ipos', '', 'issue_size');
    expect(a).toMatchObject({ outcome: 'SUPPLIED', value: '500.5' });
    const b: any = await buildDocFetcher(deps({ mark: 'TEXT', receipts: [[RHP_ID, 'ipos||openDate', '2026-10-03']] }))(IPO_ID, 'ipos', '', 'open_date');
    expect(b).toMatchObject({ outcome: 'SUPPLIED', value: '2026-10-03' });
  });

  describe('B8: only a read at or above its type re-read floor fills an empty column (F-231 class)', () => {
    const PBA_ID = '00000000-0000-4000-8000-0000000240b1';
    const docs = [{ id: PBA_ID, type: 'PRICE_BAND_AD', extractionStatus: 'COMPLETED', isActive: true, sha256: 'b'.repeat(64), filingDate: '2026-09-30' }];
    const run = (versions?: Record<string, string | null>) =>
      buildDocFetcher({
        ...deps({ mark: 'TEXT', docs, versions, receipts: [[PBA_ID, 'ipos||priceRangeMax', '82']] }),
        manifestDocumentType: () => 'PRICE_BAND_AD',
      })(IPO_ID, 'ipos', '', 'price_range_max');

    it('stale-version PRICE_BAND_AD receipt "82" + empty price_range_max -> not written', async () => {
      const a: any = await run({ [PBA_ID]: STALE_PBA_VERSION });
      expect(a).toMatchObject({ outcome: 'CHECK_FAILED', transient: true });
      expect(a.reason).toMatch(/below its type's re-read floor/);
    });

    it('no recorded version -> not written (fail closed)', async () => {
      const a: any = await run({ [PBA_ID]: null });
      expect(a.outcome).toBe('CHECK_FAILED');
    });

    it('current-version receipt -> written', async () => {
      const a: any = await run();
      expect(a).toMatchObject({ outcome: 'SUPPLIED', value: 82, documentId: PBA_ID }); // ipos.price_range_max is an integer column
    });
  });
});

describe('F-240 the real walk over the real DOC fetcher', () => {
  it('nityas objectives: ONE normal write with the decoded RHP value and the RHP as evidence, plan row SUPPLIED', async () => {
    const recorded: any[] = [];
    const queue = [
      {
        id: 'plan-240', ipoId: IPO_ID, tableName: 'ipos', rowKey: '', fieldName: 'objectives',
        rank1Source: 'DOC', rank2Source: null, rank3Source: null, state: 'CHECK_FAILED' as const,
        chosenSource: null, chosenRank: null, attempts: 3, cause: null, claimToken: 'tok-240',
        manifestVersion: 2, policyOrigin: 'registry:2', reopenedUnderPolicy: null,
      },
    ];
    const orchestrator = {
      consolidatedUpsertIPO: vi.fn(async () => ({
        consolidation: { fieldResults: [{ fieldName: 'objectives', chosenSource: 'DRHP', finalValue: JSON.parse(RHP_OBJECTIVES) }] },
      })),
      consolidatedUpsertChildRows: vi.fn(),
    };
    const listDocDifferenceForAdmin = vi.fn(async () => undefined);
    const walkDeps = {
      fieldPlanRepository: {
        claimNextDueField: vi.fn(async () => queue.shift() ?? null),
        recordOutcome: vi.fn(async (p: any) => { recorded.push(p); return { written: true }; }),
        releaseClaimUnrecorded: vi.fn(async () => ({ released: true })),
        restoreSettledAfterReopen: vi.fn(async () => ({ restored: true })),
      },
      orchestrator,
      sourceFetchers: { DOC: buildDocFetcher(deps()) },
      ipoRepository: { findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Nityas Gems and Jewellery Ltd', segment: 'SME', objectives: null })) },
      resolvePolicy: () => ({ ranks: ['DOC'], documentType: 'RHP', origin: { kind: 'registry', version: 2 }, na: false, incapable: {} }),
      trackWitnessVerdict: vi.fn(),
      listDocDifferenceForAdmin,
    } as unknown as FieldPlanWalkDeps;
    await walkFieldPlanForIPO(IPO_ID, walkDeps, { deadlineMs: 1_000_000, now: () => 0 });
    expect(orchestrator.consolidatedUpsertIPO).toHaveBeenCalledTimes(1);
    const call = orchestrator.consolidatedUpsertIPO.mock.calls[0] as any[];
    expect(call[0]).toMatchObject({ id: IPO_ID, objectives: JSON.parse(RHP_OBJECTIVES) });
    expect(call[1]).toBe('DRHP');
    expect(recorded[0]).toMatchObject({ state: 'SUPPLIED', chosen: { source: 'DOC', documentId: RHP_ID, documentType: 'RHP' } });
    expect(listDocDifferenceForAdmin).not.toHaveBeenCalled();
  });
});
