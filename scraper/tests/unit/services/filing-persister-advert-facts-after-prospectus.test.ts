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
  storedPromoters?: Array<{ name: string; waca: string | null }>;
  ipo?: Record<string, unknown>;
}

function makeDeps({ receipts = {}, stored = [], storedPromoters = [], ipo = {} }: Setup) {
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
    promoters: {
      replacePromoters: calls.promoters,
      replaceAcquisitionRanges: vi.fn(),
      listPromotersByIpo: vi.fn(async () => storedPromoters),
    },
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
  return {
    receipts,
    stored: calls.intermediaries.mock.calls[0]?.[1] as Row[],
    storedPromoters: calls.promoters.mock.calls[0]?.[1] as Array<{ name: string; waca: string | null }>,
  };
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

describe('a later advert of the same offering', () => {
  type State = Awaited<ReturnType<typeof advertRead>>;
  /** The receipts of a second advert read, under its own document id and filing date. */
  const second = (state: State, filingDate: string): Record<string, Receipt[]> =>
    Object.fromEntries(
      Object.entries(state.receipts).map(([table, rows]) => [
        table,
        rows.map((r) => ({ ...r, document: { ...r.document, documentId: 'ad2-doc', filingDate: filingDate as never } })),
      ])
    );
  const both = (a: State, b: Record<string, Receipt[]>) =>
    Object.fromEntries(Object.keys(a.receipts).map((t) => [t, [...a.receipts[t], ...(b[t] ?? [])]]));

  const dated = (state: State, filingDate: string): State => ({
    ...state,
    receipts: Object.fromEntries(
      Object.entries(state.receipts).map(([table, rows]) => [
        table,
        rows.map((r) => ({ ...r, document: { ...r.document, filingDate: filingDate as never } })),
      ])
    ),
  });

  async function prospectusAfter(setup: Setup) {
    const { deps, calls } = makeDeps(setup);
    await persist(deps, prospectus(), 'PROSPECTUS');
    return { cost: written(calls.promoters)[0].waca, rows: roles(written(calls.intermediaries)) };
  }

  it('keeps the corrected cost the newer advert gave, never the older one', async () => {
    const first = await advertRead();
    const corrected = await advertRead(advert({ promoter_waca: 0.09 }));
    const out = await prospectusAfter({ ...corrected, receipts: both(dated(first, '2027-01-01'), second(corrected, '2027-01-02')) });
    expect(out.cost).toBe('0.09');
  });

  it('writes no cost when two adverts of one date give different costs', async () => {
    const first = await advertRead();
    const corrected = await advertRead(advert({ promoter_waca: 0.09 }));
    const receipts = both(first, second(corrected, null as never));
    expect((await prospectusAfter({ ...corrected, receipts })).cost).toBeNull();
  });

  it('does not bring back a cost that is no longer stored', async () => {
    const first = await advertRead();
    const storedPromoters = [{ name: 'Asha Rao', waca: null }];
    expect((await prospectusAfter({ ...first, storedPromoters })).cost).toBeNull();
  });

  it('writes no cost the newest advert no longer prints', async () => {
    const first = await advertRead();
    const silent = await advertRead(advert({ promoter_waca: null }));
    const receipts = both(first, second(silent, '2027-01-02'));
    expect((await prospectusAfter({ ...first, receipts })).cost).toBeNull();
  });

  it('writes no cost when the stored one differs from what the newest advert prints', async () => {
    const first = await advertRead();
    const storedPromoters = [{ name: 'Asha Rao', waca: '0.0900' }];
    expect((await prospectusAfter({ ...first, storedPromoters })).cost).toBeNull();
  });

  it('drops a stored bank name the newest advert no longer prints', async () => {
    const first = await advertRead();
    const fewer = await advertRead(advert({ issue_banks: [{ name: 'HDFC Bank Limited', role: 'SPONSOR_BANK' }] }));
    const receipts = both(first, second(fewer, '2027-01-02'));
    const { rows } = await prospectusAfter({ ...first, receipts });
    expect(rows).toContain('SPONSOR_BANK:HDFC Bank Limited');
    expect(rows).not.toContain('ESCROW_BANK:ICICI Bank Limited');
    expect(rows).not.toContain('PUBLIC_ISSUE_BANK:Axis Bank Limited');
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

describe('two adverts of one offering and a prospectus, in each read order', () => {
  /** One stored state that every read writes into, as the database would. */
  function world() {
    const receipts: Record<string, Array<Receipt & { document: { filingDate: never } }>> = {};
    const dates = new Map<string, string | null>();
    let rows: Row[] = [];
    let promoters: Array<{ name: string; waca: string | null }> = [];
    return async (x: never, docType: Doc, documentId: string, filingDate: string | null) => {
      dates.set(documentId, filingDate);
      const { deps, calls } = makeDeps({ receipts, stored: rows, storedPromoters: promoters });
      (deps.ocrPrecedence as unknown as Record<string, unknown>).documentRef = vi.fn(async () => ({
        id: documentId,
        docType,
        filingDate: dates.get(documentId) ?? null,
        sha256: null,
      }));
      const summary = await persistFilingExtraction(IPO_ID, x, { docType, documentId, apply: true }, deps);
      for (const r of summary.receipt_fields) {
        if (r.value === null) continue;
        const list = (receipts[r.tableName] ??= []);
        const at = list.findIndex((o) => o.document.documentId === documentId && o.rowKey === r.rowKey && o.fieldName === r.fieldName);
        list.splice(at < 0 ? list.length : at, at < 0 ? 0 : 1, {
          rowKey: r.rowKey,
          fieldName: r.fieldName,
          value: r.value,
          sourceText: 'TEXT',
          document: { documentId, docType, filingDate: filingDate as never },
        });
      }
      rows = (calls.intermediaries.mock.calls.at(-1)?.[1] as Row[] | undefined) ?? rows;
      promoters = (calls.promoters.mock.calls.at(-1)?.[1] as typeof promoters | undefined) ?? promoters;
      return { cost: promoters[0]?.waca ?? null, names: roles(rows).filter((n) => n !== BRLM) };
    };
  }

  const FIRST_DATE = '2027-01-01';
  const LATER = '2027-01-02';
  const otherSponsor = [
    { name: 'Kotak Mahindra Bank Limited', role: 'SPONSOR_BANK' },
    { name: 'ICICI Bank Limited', role: 'ESCROW_BANK' },
    { name: 'Axis Bank Limited', role: 'PUBLIC_ISSUE_BANK' },
  ];
  const SECOND = {
    same: {},
    other: { promoter_waca: 0.09, issue_banks: otherSponsor },
    noPromoters: { promoter_names: null, promoter_waca: null },
    noBanks: { issue_banks: null },
  } as const;
  const without = (...prefixes: string[]) => ADVERT_ONLY.filter((n) => !prefixes.some((p) => n.startsWith(p)));
  const NO_BANKS = without('SPONSOR_BANK', 'ESCROW_BANK', 'PUBLIC_ISSUE_BANK');
  const NO_SPONSOR = without('SPONSOR_BANK');

  type Order = '1,2,P' | '2,1,P' | '1,P,2,P';
  type Case = [keyof typeof SECOND, string | null, Order, string | null, string[]];
  const CASES: Case[] = [
    // second advert filed later
    ['same', LATER, '1,2,P', '0.08', ADVERT_ONLY],
    ['same', LATER, '2,1,P', '0.08', ADVERT_ONLY],
    ['same', LATER, '1,P,2,P', '0.08', ADVERT_ONLY],
    ['other', LATER, '1,2,P', '0.09', [...NO_SPONSOR, 'SPONSOR_BANK:Kotak Mahindra Bank Limited'].sort()],
    ['other', LATER, '2,1,P', '0.09', [...NO_SPONSOR, 'SPONSOR_BANK:Kotak Mahindra Bank Limited'].sort()],
    ['noPromoters', LATER, '1,2,P', null, ADVERT_ONLY],
    ['noPromoters', LATER, '2,1,P', null, ADVERT_ONLY],
    ['noPromoters', LATER, '1,P,2,P', null, ADVERT_ONLY],
    ['noBanks', LATER, '1,2,P', '0.08', NO_BANKS],
    ['noBanks', LATER, '2,1,P', '0.08', NO_BANKS],
    ['noBanks', LATER, '1,P,2,P', '0.08', NO_BANKS],
    // both adverts of one date: a silent one does not contradict, a different value does
    ['same', FIRST_DATE, '1,2,P', '0.08', ADVERT_ONLY],
    ['other', FIRST_DATE, '1,2,P', null, NO_SPONSOR],
    ['other', FIRST_DATE, '2,1,P', null, NO_SPONSOR],
    ['noPromoters', FIRST_DATE, '1,2,P', '0.08', ADVERT_ONLY],
    ['noPromoters', FIRST_DATE, '2,1,P', '0.08', ADVERT_ONLY],
    // the second advert's own read already replaced the stored list, so its bank rows are gone before the prospectus
    ['noBanks', FIRST_DATE, '1,2,P', '0.08', NO_BANKS],
    ['noBanks', FIRST_DATE, '2,1,P', '0.08', ADVERT_ONLY],
    // second advert has no filing date: which is newer is unknown, so both must print it
    ['same', null, '1,2,P', '0.08', ADVERT_ONLY],
    ['noPromoters', null, '1,2,P', null, ADVERT_ONLY],
    ['noBanks', null, '1,2,P', '0.08', NO_BANKS],
  ];

  it.each(CASES)('second advert %s, dated %s, read %s', async (second, date, order, cost, names) => {
    const run = world();
    let out = { cost: null as string | null, names: [] as string[] };
    for (const step of order.split(',')) {
      if (step === '1') out = await run(advert(), 'PRICE_BAND_AD', 'ad1', FIRST_DATE);
      else if (step === '2') out = await run(advert(SECOND[second]), 'PRICE_BAND_AD', 'ad2', date);
      else out = await run(prospectus(), 'PROSPECTUS', 'pro', '2027-01-20');
    }
    expect(out).toEqual({ cost, names });
  });
});
