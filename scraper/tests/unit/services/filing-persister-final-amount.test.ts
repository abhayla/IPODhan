/**
 * OD-391: after an issue closes, a stored final amount is not replaced by a document that predates it.
 *
 * Real case (Travelstack, proven on local database 27 Dec 2026): the RHP prints "up to Rs 2,000 million" of
 * fresh issue; production holds the final 198.71 crore from Chittorgarh report 82. The IPO closed on 8 Dec.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { upsertIPOMock } = vi.hoisted(() => ({ upsertIPOMock: vi.fn(async (..._args: unknown[]) => 'ipo-id') }));
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: upsertIPOMock }));
const { warnMock } = vi.hoisted(() => ({ warnMock: vi.fn() }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: warnMock, error: vi.fn(), debug: vi.fn() },
}));

import {
  persistFilingExtraction,
  type FilingExtraction,
  type FilingPersisterDeps,
} from '../../../src/services/filing-persister';
import { lineageDocType, storedFinalAmountStands } from '../../../src/services/final-amount-guard';
import { SHARE_FACT_SWITCHES, shareFactSwitches } from '../../../src/services/filing-share-facts';

const IPO_ID = '6a7e3291-b9b8-4918-a011-868c7e8be5c8';
const CG = { source: 'CHITTORGARH', dataLineage: { method: 'CHITTORGARH_REPORT_82' } };
const STORED_DETAILS = { freshIssue: '1987100000.00', ofsIssue: '4476600000.00', sharesPostIssue: null };

interface Setup {
  docType?: 'RHP' | 'PROSPECTUS' | 'PRICE_BAND_AD';
  status?: string;
  closeDate?: string;
  values?: Record<string, unknown>;
  issueSize?: string;
  cover?: boolean;
  stored?: Record<string, unknown> | null;
  /** field_sources row per `table.column`. */
  records?: Record<string, { source: string; dataLineage?: Record<string, unknown> }>;
}

async function run({
  docType = 'RHP',
  status = 'LISTED',
  closeDate = '2026-12-08',
  values = { fresh_issue_amount: 2000 },
  issueSize = '6463700000.00',
  cover = true,
  stored = STORED_DETAILS,
  records = { 'ipo_details.freshIssue': CG, 'ipo_details.ofsIssue': CG, 'ipos.issueSize': CG },
}: Setup = {}) {
  const details = vi.fn(async (_id: string, _values: Record<string, unknown>) => undefined);
  const reservation = vi.fn(async (..._args: unknown[]) => undefined);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID, companyName: 'Travelstack Tech Limited', slug: 'travelstack-tech-ltd', segment: 'MAINBOARD',
        offeringType: 'IPO', status, openDate: '2026-12-04', closeDate, issueSize,
        priceRangeMin: 166, priceRangeMax: 175,
      })),
    },
    financialStatements: { upsert: vi.fn(), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn(async (r: unknown) => r) },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn(async () => []) },
    financialData: { upsert: vi.fn(async (r: unknown) => r) },
    fieldSources: {
      findByField: vi.fn(async (_i: string, table: string, column: string) => records[`${table}.${column}`] ?? null),
      trackFieldUpdate: vi.fn(async () => ({})),
    },
    ipoDetailsWriter: { upsert: details },
    reservation: { replaceForIpo: reservation },
    shareFactSwitches: shareFactSwitches(Object.fromEntries(Object.values(SHARE_FACT_SWITCHES).map((name) => [name, 'true']))),
    ocrPrecedence: { storedDetails: vi.fn(async () => stored), finalDocumentRead: vi.fn(async () => false), corrigendumOnFile: vi.fn(async () => false) },
  } as unknown as FilingPersisterDeps;

  const all: Record<string, unknown> = { ...(cover ? { headline_source: 'PROSPECTUS_COVER' } : {}), ...values };
  const fields: FilingExtraction['fields'] = {};
  // The share-count reader takes a value only with its page and quoted row.
  for (const [k, v] of Object.entries(all)) fields[k] = { value: v, page: 1, quote: `${k} ${v}`, check: { name: k, passed: true } };
  await persistFilingExtraction(
    IPO_ID,
    { doc_type: docType, source_doc: 'travelstack.pdf', pages: 3, extraction_status: 'OK', unit: 'millions', fiscal_years: [], fields },
    { docType, apply: true, documentId: 'newer' },
    deps
  );
  return {
    details: (details.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>,
    ipos: (upsertIPOMock.mock.calls[0]?.[1] ?? {}) as Record<string, unknown>,
    reservation,
  };
}

const FULL_AMOUNTS = { fresh_issue_amount: 2000, ofs_amount: 4463.7, total_offer_amount_at_cap: 6463.7 };

describe('filing-persister: a stored final amount after close (OD-391)', () => {
  beforeEach(() => upsertIPOMock.mockClear());

  it("keeps Travelstack's final fresh issue against the RHP cover's 'up to' amount", async () => {
    const { details } = await run();
    expect(details).not.toHaveProperty('freshIssue');
  });

  it('keeps both legs and the issue size against a price band advertisement read after close', async () => {
    const { details, ipos } = await run({ docType: 'PRICE_BAND_AD', cover: false, values: FULL_AMOUNTS, issueSize: '6450000000.00' });
    expect(details).not.toHaveProperty('freshIssue');
    expect(details).not.toHaveProperty('ofsIssue');
    expect(ipos.issueSize).not.toBe(6_463_700_000);
  });

  it('writes neither leg when one is kept, so a final figure is never paired with an up-to figure (F-51)', async () => {
    const { details } = await run({
      values: FULL_AMOUNTS,
      stored: { ...STORED_DETAILS, ofsIssue: null },
    });
    expect(details).not.toHaveProperty('freshIssue');
    expect(details).not.toHaveProperty('ofsIssue');
  });

  const SHARES = { shares_pre_issue: 146019175, shares_post_issue: 157447000 };
  const SHARES_STORED = { ...STORED_DETAILS, sharesPostIssue: 157374000 };
  const SHARES_RECORDS = { 'ipo_details.sharesPostIssue': CG };

  it('keeps a final share count after the issue', async () => {
    const { details } = await run({ values: SHARES, stored: SHARES_STORED, records: SHARES_RECORDS });
    expect(details).not.toHaveProperty('sharesPostIssue');
  });

  it('an open issue takes the share count the document prints', async () => {
    const { details } = await run({ status: 'OPEN', closeDate: '2099-01-10', values: SHARES, stored: SHARES_STORED, records: SHARES_RECORDS });
    expect(details.sharesPostIssue).toBe(157447000);
  });

  it("an open issue still takes the document's amount", async () => {
    const { details, ipos } = await run({ status: 'OPEN', closeDate: '2099-01-10', values: FULL_AMOUNTS });
    expect(details.freshIssue).toBe('2000000000');
    expect(ipos.issueSize).toBe(6_463_700_000);
  });

  it('a final prospectus replaces a stored figure after close', async () => {
    const { details, ipos } = await run({ docType: 'PROSPECTUS', values: FULL_AMOUNTS });
    expect(details.freshIssue).toBe('2000000000');
    expect(ipos.issueSize).toBe(6_463_700_000);
  });

  it('fills an empty column after close (nothing final is stored to protect)', async () => {
    const { details } = await run({ issueSize: '', stored: { freshIssue: null, ofsIssue: null }, records: {} });
    expect(details.freshIssue).toBe('2000000000');
  });

  // Production values of Swara Baby Products on 27 Dec 2026 (public API). Its RHP prints "up to" Rs 5,000
  // million fresh and Rs 3,000 million offer for sale; the final prospectus prints 4,500.00 and 1,816.88.
  // The stored figures are Chittorgarh report 82 (provenance-readings run 52063834482).
  const SWARA = { status: 'LISTED', closeDate: '2026-12-04', issueSize: '6317100000.00' };
  const SWARA_RHP = { fresh_issue_amount: 5000, ofs_amount: 3000, total_offer_amount_at_cap: 8000 };
  const SWARA_STORED = { freshIssue: '4500500000.00', ofsIssue: '1816600000.00' };

  it("keeps Swara's final amounts when its RHP is read again", async () => {
    const { details, ipos } = await run({ ...SWARA, values: SWARA_RHP, stored: SWARA_STORED });
    expect(details).not.toHaveProperty('freshIssue');
    expect(details).not.toHaveProperty('ofsIssue');
    expect(ipos.issueSize).not.toBe(8_000_000_000);
  });

  it("W1: does not put the RHP's 'up to' amount into an empty leg beside a final leg", async () => {
    const { details } = await run({
      ...SWARA, values: { fresh_issue_amount: 5000 }, stored: { freshIssue: null, ofsIssue: '1816600000.00' },
    });
    expect(details).not.toHaveProperty('freshIssue');
  });

  it("W1: does not put 'up to' legs beside a final issue size", async () => {
    const { details } = await run({
      ...SWARA, values: SWARA_RHP, stored: { freshIssue: null, ofsIssue: null }, records: { 'ipos.issueSize': CG },
    });
    expect(details).not.toHaveProperty('freshIssue');
    expect(details).not.toHaveProperty('ofsIssue');
  });

  it('fills an empty leg that adds up to the final issue size (a pure fresh issue)', async () => {
    const { details } = await run({
      issueSize: '2000000000.00', values: { fresh_issue_amount: 2000 },
      stored: { freshIssue: null, ofsIssue: null }, records: { 'ipos.issueSize': CG },
    });
    expect(details.freshIssue).toBe('2000000000');
  });
});

const PROSPECTUS_STORED = { source: 'DRHP', dataLineage: { docType: 'PROSPECTUS', documentId: 'prospectus' } };
const PROSPECTUS_RECORDS = {
  'ipo_details.freshIssue': PROSPECTUS_STORED,
  'ipo_details.ofsIssue': PROSPECTUS_STORED,
  'ipos.issueSize': PROSPECTUS_STORED,
};

describe('filing-persister: the final prospectus amount stands against an earlier document (B1)', () => {
  beforeEach(() => upsertIPOMock.mockClear());

  it.each(['RHP', 'PRICE_BAND_AD'] as const)('a %s read after the prospectus changes no amount', async (docType) => {
    const { details, ipos } = await run({
      docType, cover: docType === 'RHP', values: FULL_AMOUNTS, issueSize: '6450000000.00', records: PROSPECTUS_RECORDS,
    });
    expect(details).not.toHaveProperty('freshIssue');
    expect(details).not.toHaveProperty('ofsIssue');
    expect(ipos).not.toHaveProperty('issueSize');
  });

  it('does not rewrite an equal amount, so the record keeps naming the prospectus', async () => {
    const { details } = await run({ values: { fresh_issue_amount: 1987.1 }, records: PROSPECTUS_RECORDS });
    expect(details).not.toHaveProperty('freshIssue');
  });

  it("does not put the RHP's amount into an empty leg beside a prospectus leg", async () => {
    const { details } = await run({
      values: { fresh_issue_amount: 2000 }, stored: { freshIssue: null, ofsIssue: '4476600000.00' },
      records: { 'ipo_details.ofsIssue': PROSPECTUS_STORED },
    });
    expect(details).not.toHaveProperty('freshIssue');
  });
});

describe('filing-persister: a stored amount with no source record (W1)', () => {
  beforeEach(() => { upsertIPOMock.mockClear(); warnMock.mockClear(); });

  it.each(['RHP', 'PRICE_BAND_AD'] as const)('is kept against a %s after close, and the difference is flagged', async (docType) => {
    const { details } = await run({ docType, cover: docType === 'RHP', values: FULL_AMOUNTS, records: {} });
    expect(details).not.toHaveProperty('freshIssue');
    expect(warnMock).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'final-amount-differs', column: 'freshIssue', storedSource: null }),
      expect.any(String)
    );
  });

  it('is replaced by the prospectus', async () => {
    const { details } = await run({ docType: 'PROSPECTUS', values: FULL_AMOUNTS, records: {} });
    expect(details.freshIssue).toBe('2000000000');
  });
});

describe('filing-persister: share counts after close come from one document as a set (W2)', () => {
  beforeEach(() => upsertIPOMock.mockClear());

  const COUNTS = {
    offer_shares_total: 1000, rsv_qib: 500, rsv_nii: 150, rsv_bnii: 100, rsv_snii: 50, rsv_retail: 350,
  };
  const NO_COUNTS = { qibSharesOffered: null, niiSharesOffered: null, retailSharesOffered: null };
  /** 1000 shares at the upper band of 175: the size these counts belong to (4.4). */
  const SIZE_OF_COUNTS = '175000.00';

  it('a kept QIB count withholds the other counts and keeps the rest of the reservation write', async () => {
    const { details, reservation } = await run({
      values: COUNTS, issueSize: SIZE_OF_COUNTS, stored: { ...NO_COUNTS, qibSharesOffered: 499 }, records: { 'ipo_details.qibSharesOffered': CG },
    });
    for (const column of Object.keys(NO_COUNTS)) expect(details).not.toHaveProperty(column);
    expect(reservation).toHaveBeenCalledTimes(1);
    const [, rows, options] = reservation.mock.calls[0] as [string, Array<{ category: string }>, { keep: string[] }];
    expect(rows.map((r) => r.category)).toEqual([]);
    // Only what this document supplies is replaced: a stored row it has no figure for (EMPLOYEE) survives.
    expect(options).toEqual({ keepOthers: true });
  });

  it('counts that agree with the final ones are written with every category', async () => {
    const { details, reservation } = await run({
      values: COUNTS, issueSize: SIZE_OF_COUNTS, stored: { ...NO_COUNTS, qibSharesOffered: 500 }, records: { 'ipo_details.qibSharesOffered': CG },
    });
    expect(details.niiSharesOffered).toBe(150);
    expect((reservation.mock.calls[0]?.[1] as unknown[]).length).toBe(5);
  });

  it('counts that add up but do not give the issue size replace no stored category or offered count (4.4)', async () => {
    const { details, reservation } = await run({ values: COUNTS, stored: NO_COUNTS, records: {} });
    for (const column of Object.keys(NO_COUNTS)) expect(details).not.toHaveProperty(column);
    expect(reservation).not.toHaveBeenCalled();
  });

  const BEFORE_CLOSE = { status: 'UPCOMING', closeDate: '2099-01-08' };

  it.each(['RHP', 'PROSPECTUS'] as const)('judges a %s that resizes the issue against the size it prints (4.4)', async (docType) => {
    const { details, reservation } = await run({
      docType, ...BEFORE_CLOSE, values: { ...COUNTS, total_offer_amount_at_cap: 0.175 }, issueSize: '220000000.00', stored: NO_COUNTS, records: {},
    });
    expect(details.niiSharesOffered).toBe(150);
    expect(reservation).toHaveBeenCalledTimes(1);
  });

  it('withholds a table that fits the replaced size but not the one the document prints (4.4)', async () => {
    const { reservation } = await run({
      ...BEFORE_CLOSE, values: { ...COUNTS, total_offer_amount_at_cap: 220 }, issueSize: SIZE_OF_COUNTS, stored: NO_COUNTS, records: {},
    });
    expect(reservation).not.toHaveBeenCalled();
  });
});

describe('final-amount guard: the lineage the issue size repair writes (B1)', () => {
  it('reads documentType as the document type, so its prospectus figure stands', () => {
    const storedDocType = lineageDocType({ dataLineage: { documentType: 'PROSPECTUS' } });
    expect(storedFinalAmountStands({
      tableName: 'ipos', column: 'issueSize', docType: 'RHP', storedValue: '6317100000.00', storedSource: 'DRHP',
      storedDocType, issue: { status: 'LISTED' }, today: '2026-12-28',
    })).toBe(true);
  });
});
