/**
 * The final document replaces the draft's tables; a table it cannot read is held blank, and the
 * draft read again writes nothing over it. Before this, an RHP whose table was missed (Oswal
 * Cables' peer table, split over two pages) left the DRHP's rows on the page, and with no ranking a
 * DRHP re-read replaced the RHP's promoters and risk factors.
 */
import { describe, it, expect, vi } from 'vitest';
vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
import { persistFilingExtraction } from '../../../src/services/filing-persister.js';
import type { FilingPersisterDeps } from '../../../src/services/filing-persister.js';

const IPO_ID = '11111111-2222-3333-4444-555555555555';
const f = (value: unknown, passed = true) => ({ value, check: { passed } });
const unreadable = {
  fields: { promoter_names: f(null, false), risk_factors: f(null, false), peer_companies: f(null, false), waca_last_1y: f(null, false) },
} as never;
const readable = {
  fields: {
    promoter_names: f(['Draft Promoter']),
    risk_factors: f([{ heading: 'Draft risk' }]),
    peer_companies: f([{ name: 'Draft Peer', pe: '14.58' }]),
    waca_last_1y: f(10),
  },
} as never;
const years = (...list: number[]) =>
  ({
    unit: 'MILLION',
    fiscal_years: list,
    fields: { revenue_by_fy: f(Object.fromEntries(list.map((y) => [String(y), 100 + y - list[0]]))) },
  }) as never;

const LISTS = ['promoters', 'promoter_acquisition_ranges', 'ipo_risk_factors', 'peer_companies'];

function makeDeps(
  opts: { finalRead?: boolean; printedBy?: string[]; storedYears?: number[]; yearsPrintedBy?: string[]; protectedColumn?: string } = {}
) {
  const calls = {
    promoters: vi.fn(),
    ranges: vi.fn(),
    risk: vi.fn(),
    peers: vi.fn(),
    removePeers: vi.fn(),
    details: vi.fn(),
    deleteYears: vi.fn(),
  };
  const deps = {
    ipoRepository: { findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Fixture Ltd', status: 'UPCOMING', registrar: null })) },
    financialStatements: {
      upsert: vi.fn(async (row: unknown) => row),
      listByIpo: vi.fn(async () =>
        (opts.storedYears ?? []).map((fiscalYear) => ({ id: `r${fiscalYear}`, ipoId: IPO_ID, fiscalYear, basis: 'RESTATED', unit: 'MILLION', revenue: '100' }))
      ),
      deleteYears: calls.deleteYears,
    },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: calls.promoters, replaceAcquisitionRanges: calls.ranges },
    riskFactors: { replaceForIpo: calls.risk },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: calls.peers, removeDraftDocumentRows: calls.removePeers },
    financialData: { upsert: vi.fn() },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: calls.details },
    ocrPrecedence: {
      textReceipts: vi.fn(async () => []),
      documentRef: vi.fn(async () => null),
      storedDetails: vi.fn(async () => null),
      finalDocumentRead: vi.fn(async () => opts.finalRead ?? false),
      tableReceipts: vi.fn(async (_ipo: string, table: string) => {
        const by = (docType: string, rowKey: string) => ({
          rowKey,
          fieldName: 'name',
          document: { documentId: `${docType}-1`, docType, filingDate: null },
        });
        if (table === 'financial_statements') {
          return (opts.storedYears ?? []).flatMap((y) => (opts.yearsPrintedBy ?? ['DRHP']).map((t) => ({ ...by(t, `${y}:RESTATED`), fieldName: 'revenue' })));
        }
        return LISTS.includes(table) ? (opts.printedBy ?? ['DRHP']).map((t) => by(t, '')) : [];
      }),
    },
    ...(opts.protectedColumn
      ? {
          protectionFilter: vi.fn(async (_i: string, _t: string, data: Record<string, unknown>) => ({
            filtered: Object.fromEntries(Object.entries(data).filter(([k]) => k !== opts.protectedColumn)),
          })),
        }
      : {}),
  } as unknown as FilingPersisterDeps;
  return { deps, calls };
}

const persist = (deps: FilingPersisterDeps, x: never, docType: 'DRHP' | 'RHP' | 'PROSPECTUS') =>
  persistFilingExtraction(IPO_ID, x, { docType, documentId: 'd-1', apply: true }, deps);

describe('a final document that cannot read a table', () => {
  it('holds the draft rows blank', async () => {
    const { deps, calls } = makeDeps();
    await persist(deps, unreadable, 'RHP');
    expect(calls.promoters).toHaveBeenCalledWith(IPO_ID, []);
    expect(calls.ranges).toHaveBeenCalledWith(IPO_ID, []);
    expect(calls.risk).toHaveBeenCalledWith(IPO_ID, []);
    expect(calls.removePeers).toHaveBeenCalledWith(IPO_ID, expect.stringContaining('RHP'));
  });

  it.each([
    ['the RHP also printed them', ['DRHP', 'RHP']],
    ['the price band advert also printed them', ['DRHP', 'PRICE_BAND_AD']],
    ['nothing is on record for them', []],
  ])('keeps the rows when %s', async (_why, printedBy) => {
    const { deps, calls } = makeDeps({ printedBy });
    await persist(deps, unreadable, 'RHP');
    for (const c of [calls.promoters, calls.ranges, calls.risk, calls.removePeers]) expect(c).not.toHaveBeenCalled();
  });

  it('a draft that cannot read a table removes nothing', async () => {
    const { deps, calls } = makeDeps();
    await persist(deps, unreadable, 'DRHP');
    for (const c of [calls.promoters, calls.ranges, calls.risk, calls.removePeers]) expect(c).not.toHaveBeenCalled();
  });
});

describe('a draft read again after the final document', () => {
  it('writes none of the list tables', async () => {
    const { deps, calls } = makeDeps({ finalRead: true });
    await persist(deps, readable, 'DRHP');
    for (const c of [calls.promoters, calls.ranges, calls.risk, calls.peers]) expect(c).not.toHaveBeenCalled();
  });

  it('writes them when no final document has been read (control)', async () => {
    const { deps, calls } = makeDeps();
    await persist(deps, readable, 'DRHP');
    for (const c of [calls.promoters, calls.ranges, calls.risk, calls.peers]) expect(c).toHaveBeenCalled();
  });
});

describe('years only the draft printed', () => {
  it('go when the final document states three newer years', async () => {
    const { deps, calls } = makeDeps({ storedYears: [2023, 2024, 2025] });
    await persist(deps, years(2024, 2025, 2026), 'RHP');
    expect(calls.deleteYears).toHaveBeenCalledWith(IPO_ID, 'RESTATED', [2023]);
  });

  it.each([
    ['the advert also printed the year', { yearsPrintedBy: ['DRHP', 'PRICE_BAND_AD'] }],
    ['no document is on record for the year', { yearsPrintedBy: [] }],
    ['an admin protects one of its figures', { protectedColumn: 'netWorth' }],
  ])('stay when %s', async (_why, extra) => {
    const { deps, calls } = makeDeps({ storedYears: [2023, 2024, 2025], ...extra });
    await persist(deps, years(2024, 2025, 2026), 'RHP');
    expect(calls.deleteYears).not.toHaveBeenCalled();
  });

  it('stay when the final document gave fewer than three years', async () => {
    const { deps, calls } = makeDeps({ storedYears: [2023, 2024, 2025] });
    await persist(deps, years(2025, 2026), 'RHP');
    expect(calls.deleteYears).not.toHaveBeenCalled();
  });
});
