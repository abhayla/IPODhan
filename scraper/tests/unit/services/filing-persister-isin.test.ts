/**
 * The company ISIN an offer document states reaches `ipos.isin` (row E-link-check-refuses-good-pages):
 * blank only, never over a stored value, never one another IPO holds. INE2HP101027 is the ISIN Oswal
 * Cables' RHP states (SEBI 1797933083646.PDF, page index 442).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { upsertIPOMock } = vi.hoisted(() => ({ upsertIPOMock: vi.fn(async () => ({})) }));
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: upsertIPOMock }));
vi.mock('../../../src/utils/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { persistFilingExtraction, type FilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister';

const IPO_ID = '6238beb5-0b91-4cc4-b341-fb554dfc350c';
const ISIN = 'INE2HP101027';

function extraction(isin: string | null, ocrPages: number[] = []): FilingExtraction {
  return {
    doc_type: 'RHP', source_doc: 'oswal.pdf', pages: 550, extraction_status: 'OK', unit: 'millions', fiscal_years: [], ocr_pages: ocrPages,
    fields: {
      isin: { value: isin, page: 442, check: { name: 'isin_company_equity_share', passed: true, detail: "Our Company’s ISIN is INE2HP101027" } },
    },
  } as FilingExtraction;
}

function makeDeps(stored: string | null, holder: string | null = null) {
  const listForAdmin = vi.fn(async () => undefined);
  const findByIsin = vi.fn(async () => (holder ? { id: holder, slug: 'other-ipo' } : null));
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID, companyName: 'Oswal Cables', slug: 'oswal-cables', segment: 'MAINBOARD', offeringType: 'IPO', status: 'UPCOMING',
        listingExchanges: ['NSE', 'BSE'], openDate: new Date('2026-12-28'), closeDate: new Date('2026-12-30'), isin: stored,
      })),
      findByIsin,
    },
    adminListing: { listForAdmin },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn(async () => ({})) },
    financialStatements: { upsert: vi.fn(), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn() },
    financialData: { upsert: vi.fn() },
    ipoDetailsWriter: { upsert: vi.fn() },
  } as unknown as FilingPersisterDeps;
  return { deps, listForAdmin, findByIsin };
}

const run = (s: ReturnType<typeof makeDeps>, x: FilingExtraction) =>
  persistFilingExtraction(IPO_ID, x, { docType: 'RHP', apply: true, documentId: 'doc-1' }, s.deps);
const writtenIsin = () => (upsertIPOMock.mock.calls[0] as unknown as [unknown, Record<string, unknown>] | undefined)?.[1]?.isin;

describe('filing-persister: the ISIN an offer document states', () => {
  beforeEach(() => upsertIPOMock.mockClear());

  it('fills a blank ipos.isin as a document value', async () => {
    const s = makeDeps(null);
    const summary = await run(s, extraction(ISIN));
    expect(writtenIsin()).toBe(ISIN);
    expect((upsertIPOMock.mock.calls[0] as unknown as unknown[])[2]).toBe('DRHP');
    expect(summary.ipos_fields).toContain('isin');
    expect(s.listForAdmin).not.toHaveBeenCalled();
  });

  it('never overwrites a stored ISIN, and lists the difference', async () => {
    const s = makeDeps('INE455K01017');
    const summary = await run(s, extraction(ISIN));
    expect(writtenIsin()).toBeUndefined();
    expect(summary.skipped_failed_check.some((x) => x.startsWith('ipos.isin:'))).toBe(true);
    expect(s.listForAdmin).toHaveBeenCalledWith(expect.objectContaining({ fieldName: 'isin', value: ISIN, detail: expect.objectContaining({ stored: 'INE455K01017', page: 442 }) }));
  });

  it('does nothing when the stored ISIN is the same', async () => {
    const s = makeDeps(ISIN);
    await run(s, extraction(ISIN));
    expect(writtenIsin()).toBeUndefined();
    expect(s.listForAdmin).not.toHaveBeenCalled();
  });

  it('refuses and lists an ISIN another IPO holds', async () => {
    const s = makeDeps(null, 'another-ipo-id');
    const summary = await run(s, extraction(ISIN));
    expect(writtenIsin()).toBeUndefined();
    expect(summary.skipped_failed_check.some((x) => x.includes('other-ipo'))).toBe(true);
    expect(s.listForAdmin).toHaveBeenCalledWith(expect.objectContaining({ fieldName: 'isin', value: ISIN }));
  });

  it.each([
    ['a wrong check digit', 'INE2HP101028', []],
    ['a preference share', 'INE1C2104016', []],
    ['a page read by OCR', ISIN, [442]],
  ])('refuses %s', async (_name, value, ocrPages) => {
    const s = makeDeps(null);
    await run(s, extraction(value as string, ocrPages as number[]));
    expect(writtenIsin()).toBeUndefined();
  });
});

describe('filing-persister: a final document against an ISIN read from a draft (E-isin-draft-kept)', () => {
  const DRAFT_ISIN = 'INE455K01017';
  beforeEach(() => upsertIPOMock.mockClear());

  const from = (source: string, docType: string | null) => {
    const s = makeDeps(DRAFT_ISIN);
    (s.deps.fieldSources.findByField as ReturnType<typeof vi.fn>).mockImplementation(async (_id: string, _t: string, field: string) =>
      field === 'isin' ? { source, dataLineage: docType ? { docType, documentId: 'doc-0' } : null } : null);
    return s;
  };

  it('the RHP replaces the ISIN the DRHP printed', async () => {
    const s = from('DRHP', 'DRHP');
    const summary = await run(s, extraction(ISIN));
    expect(writtenIsin()).toBe(ISIN);
    expect(summary.ipos_fields).toContain('isin');
    expect(s.listForAdmin).not.toHaveBeenCalled();
  });

  it.each([
    ['an exchange ISIN', 'NSE', null],
    ['an ISIN a final document wrote', 'DRHP', 'PROSPECTUS'],
    ['a document ISIN whose document is unknown', 'DRHP', null],
  ])('keeps %s', async (_what, source, docType) => {
    const s = from(source, docType);
    await run(s, extraction(ISIN));
    expect(writtenIsin()).toBeUndefined();
    expect(s.listForAdmin).toHaveBeenCalled();
  });

  it('a second draft never replaces the first draft ISIN', async () => {
    const s = from('DRHP', 'DRHP');
    await persistFilingExtraction(IPO_ID, extraction(ISIN), { docType: 'DRHP', apply: true, documentId: 'doc-1' }, s.deps);
    expect(writtenIsin()).toBeUndefined();
  });
});

describe('filing-persister: the document agrees with the stored ISIN (E-isin-draft-kept)', () => {
  it('files the receipt that makes the document the second source, and writes nothing', async () => {
    upsertIPOMock.mockClear();
    const summary = await run(makeDeps(ISIN), extraction(ISIN));
    expect(writtenIsin()).toBeUndefined();
    expect(summary.receipt_fields).toContainEqual(expect.objectContaining({ tableName: 'ipos', fieldName: 'isin', value: ISIN }));
  });

  it('files no receipt for an agreeing ISIN read by OCR', async () => {
    const summary = await run(makeDeps(ISIN), extraction(ISIN, [442]));
    expect(summary.receipt_fields.some((f) => f.fieldName === 'isin')).toBe(false);
  });
});
