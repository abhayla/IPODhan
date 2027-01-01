/**
 * E-encube-values-gone: a prospectus read replaced the promoter and intermediary rows whole, so the
 * promoter's share cost and the bank and syndicate names only the price band advert prints were lost.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
import { persistFilingExtraction } from '../../../src/services/filing-persister.js';
import type { FilingPersisterDeps } from '../../../src/services/filing-persister.js';

const IPO_ID = '11111111-2222-3333-4444-555555555555';
const f = (value: unknown) => ({ value, check: { passed: true } });

type Doc = 'PRICE_BAND_AD' | 'RHP' | 'PROSPECTUS';
type Receipt = { rowKey: string; fieldName: string; value: string; sourceText: string | null; document: { documentId: string; docType: string; filingDate: null } };
type Row = { ipoId: string; role: string; name: string; normalizedName: string };

const read = (fields: Record<string, unknown>) =>
  ({
    unit: 'MILLION',
    ocr_pages: [],
    fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, f(v)])),
  }) as never;

const advert = (over: Record<string, unknown> = {}) =>
  read({
    open_date: '2027-01-05',
    price_band_floor: 95,
    price_band_cap: 100,
    promoter_names: ['Asha Rao'],
    promoter_waca: 0.08,
    lead_managers: ['Alpha Capital Limited'],
    syndicate_members: [
      { name: 'Beta Securities Limited', role: 'SYNDICATE' },
      { name: 'Almondz Global Securities Limited', role: 'SUB_SYNDICATE' },
    ],
    issue_banks: [
      { name: 'HDFC Bank Limited', role: 'SPONSOR_BANK' },
      { name: 'ICICI Bank Limited', role: 'ESCROW_BANK' },
      { name: 'Axis Bank Limited', role: 'PUBLIC_ISSUE_BANK' },
    ],
    ...over,
  });

const prospectus = (over: Record<string, unknown> = {}) =>
  read({ promoter_names: ['Asha Rao'], lead_managers: ['Alpha Capital Limited'], ...over });

interface Setup {
  receipts?: Record<string, Receipt[]>;
  stored?: Row[];
  ipo?: Record<string, unknown>;
}

function makeDeps({ receipts = {}, stored = [], ipo = {} }: Setup) {
  const calls = { promoters: vi.fn(), intermediaries: vi.fn() };
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID,
        companyName: 'Fixture Ltd',
        status: 'UPCOMING',
        registrar: null,
        openDate: '2027-01-05',
        priceRangeMin: '95',
        priceRangeMax: '100',
        ...ipo,
      })),
    },
    financialStatements: { upsert: vi.fn(), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: calls.promoters, replaceAcquisitionRanges: vi.fn() },
    riskFactors: { replaceForIpo: vi.fn() },
    intermediaries: { replaceForIpo: calls.intermediaries, listByIpo: vi.fn(async () => stored) },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn(), removeDraftDocumentRows: vi.fn() },
    financialData: { upsert: vi.fn() },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: vi.fn() },
    shareholding: { replaceForIpo: vi.fn() },
    ocrPrecedence: {
      textReceipts: vi.fn(async () => []),
      documentRef: vi.fn(async () => null),
      storedDetails: vi.fn(async () => null),
      finalDocumentRead: vi.fn(async () => true),
      tableReceipts: vi.fn(async (_ipo: string, table: string) => receipts[table] ?? []),
    },
  } as unknown as FilingPersisterDeps;
  return { deps, calls };
}

const persist = (deps: FilingPersisterDeps, x: never, docType: Doc) =>
  persistFilingExtraction(IPO_ID, x, { docType, documentId: `${docType}-doc`, apply: true }, deps);

/** What the advert's own read leaves behind: its receipts and the rows it stored. */
async function advertRead(x: never = advert(), sourceText: 'TEXT' | 'OCR' = 'TEXT') {
  const { deps, calls } = makeDeps({});
  const summary = await persist(deps, x, 'PRICE_BAND_AD');
  const receipts: Record<string, Receipt[]> = {};
  for (const r of summary.receipt_fields) {
    if (r.value === null) continue;
    (receipts[r.tableName] ??= []).push({
      rowKey: r.rowKey,
      fieldName: r.fieldName,
      value: r.value,
      sourceText,
      document: { documentId: 'ad-doc', docType: 'PRICE_BAND_AD', filingDate: null },
    });
  }
  return { receipts, stored: calls.intermediaries.mock.calls[0]?.[1] as Row[] };
}

const written = (call: ReturnType<typeof vi.fn>) =>
  (call.mock.calls.at(-1)?.[1] ?? []) as Array<{ role: string; name: string; waca?: string | null }>;
const roles = (rows: Array<{ role: string; name: string }>) => rows.map((r) => `${r.role}:${r.name}`).sort();

const ADVERT_ONLY = [
  'ESCROW_BANK:ICICI Bank Limited',
  'PUBLIC_ISSUE_BANK:Axis Bank Limited',
  'SPONSOR_BANK:HDFC Bank Limited',
  'SUB_SYNDICATE:Almondz Global Securities Limited',
  'SYNDICATE:Beta Securities Limited',
];
const BRLM = 'BRLM:Alpha Capital Limited';

describe('a prospectus read after the price band advert', () => {
  it('keeps the bank and syndicate names the prospectus does not print', async () => {
    const { deps, calls } = makeDeps(await advertRead());
    await persist(deps, prospectus(), 'PROSPECTUS');
    expect(roles(written(calls.intermediaries))).toEqual([BRLM, ...ADVERT_ONLY].sort());
  });

  it('carries the promoter cost only the advert printed', async () => {
    const { deps, calls } = makeDeps(await advertRead());
    await persist(deps, prospectus(), 'PROSPECTUS');
    expect(written(calls.promoters)[0].waca).toBe('0.08');
  });

  it('lets the cost and the names the prospectus prints win, role by role', async () => {
    const { deps, calls } = makeDeps(await advertRead());
    await persist(
      deps,
      prospectus({ promoter_waca: 0.5, issue_banks: [{ name: 'Kotak Mahindra Bank Limited', role: 'SPONSOR_BANK' }] }),
      'PROSPECTUS'
    );
    expect(written(calls.promoters)[0].waca).toBe('0.5');
    const rows = roles(written(calls.intermediaries));
    expect(rows).toContain('SPONSOR_BANK:Kotak Mahindra Bank Limited');
    expect(rows).not.toContain('SPONSOR_BANK:HDFC Bank Limited');
    expect(rows).toContain('ESCROW_BANK:ICICI Bank Limited');
  });

  it('does not keep names an OCR read gave', async () => {
    const { deps, calls } = makeDeps(await advertRead(advert(), 'OCR'));
    await persist(deps, prospectus(), 'PROSPECTUS');
    expect(roles(written(calls.intermediaries))).toEqual([BRLM]);
  });

  it('keeps only the rows a text read printed when an OCR read stored others', async () => {
    const advertState = await advertRead();
    const garbled: Row = { ipoId: IPO_ID, role: 'SUB_SYNDICATE', name: 'Almondz Gicbal Securtios', normalizedName: 'almondz gicbal securtios' };
    const { deps, calls } = makeDeps({ receipts: advertState.receipts, stored: [...advertState.stored, garbled] });
    await persist(deps, prospectus(), 'PROSPECTUS');
    expect(roles(written(calls.intermediaries))).toEqual([BRLM, ...ADVERT_ONLY].sort());
  });

  it.each([
    ['a different open date', { openDate: '2027-03-09' }],
    ['a different price cap', { priceRangeMax: '120' }],
  ])('carries nothing from an advert of an offering with %s', async (_name, ipo) => {
    const { deps, calls } = makeDeps({ ...(await advertRead()), ipo });
    await persist(deps, prospectus(), 'PROSPECTUS');
    expect(roles(written(calls.intermediaries))).toEqual([BRLM]);
    expect(written(calls.promoters)[0].waca).toBeNull();
  });

  it('carries nothing from an advert that gave neither an open date nor a price cap', async () => {
    const state = await advertRead(advert({ open_date: null, price_band_cap: null, price_band_floor: null }));
    const { deps, calls } = makeDeps(state);
    await persist(deps, prospectus(), 'PROSPECTUS');
    expect(roles(written(calls.intermediaries))).toEqual([BRLM]);
    expect(written(calls.promoters)[0].waca).toBeNull();
  });

  it('carries no cost to a different promoter', async () => {
    const { deps, calls } = makeDeps(await advertRead());
    await persist(deps, prospectus({ promoter_names: ['Vikram Shah'] }), 'PROSPECTUS');
    expect(written(calls.promoters)[0].waca).toBeNull();
  });
});

describe('SteamHouse price band advert (captured envelope), then a prospectus', () => {
  const capture = (): { ocr_pages: number[] } =>
    JSON.parse(readFileSync(resolve(__dirname, '../../fixtures/ocr/steamhouse-price-band-ad.envelope.json'), 'utf-8'));
  const ipo = { openDate: '2026-09-09', priceRangeMax: '81', priceRangeMin: '77' };

  async function run(envelope: { ocr_pages: number[] }) {
    const first = makeDeps({ ipo });
    const summary = await persist(first.deps, envelope as never, 'PRICE_BAND_AD');
    const receipts: Record<string, Receipt[]> = {};
    for (const r of summary.receipt_fields) {
      if (r.value === null) continue;
      (receipts[r.tableName] ??= []).push({
        rowKey: r.rowKey,
        fieldName: r.fieldName,
        value: r.value,
        sourceText: r.sourceText ?? null,
        document: { documentId: 'ad-doc', docType: 'PRICE_BAND_AD', filingDate: null },
      });
    }
    const stored = first.calls.intermediaries.mock.calls[0][1] as Row[];
    const next = makeDeps({ receipts, stored, ipo });
    await persist(next.deps, prospectus(), 'PROSPECTUS');
    return { advert: stored, after: written(next.calls.intermediaries) };
  }

  it('drops the sub-syndicate names its scanned page gave (one of them is misread)', async () => {
    const { advert: stored, after } = await run(capture());
    expect(stored.map((r) => r.name)).toContain('SBICAP Secunities Limited');
    expect(after.filter((r) => r.role === 'SUB_SYNDICATE')).toEqual([]);
  });

  it('keeps them when the same page is a text layer', async () => {
    const { advert: stored, after } = await run({ ...capture(), ocr_pages: [] });
    const subs = (rows: Array<{ role: string; name: string }>) => roles(rows.filter((r) => r.role === 'SUB_SYNDICATE'));
    expect(subs(after)).toHaveLength(10);
    expect(subs(after)).toEqual(subs(stored));
  });
});

describe('an RHP read after the price band advert (unchanged)', () => {
  it('replaces no row the advert printed and still carries the cost', async () => {
    const { deps, calls } = makeDeps(await advertRead());
    await persist(deps, prospectus(), 'RHP');
    expect(calls.intermediaries).not.toHaveBeenCalled();
    expect(written(calls.promoters)[0].waca).toBe('0.08');
  });
});
