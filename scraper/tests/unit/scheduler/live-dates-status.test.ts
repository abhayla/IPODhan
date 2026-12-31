import { describe, it, expect, vi } from 'vitest';
import { decideExchangeOverride } from '@ipodhan/shared/services/exchange-override-rule';

/**
 * Requirement 1.8 (D208, row W1-08): an open or close date an exchange changes shows after one reading.
 * Real step, real list narrowing, real opening-day writer and real DataConsolidationService; only the
 * repositories are fakes.
 */
vi.mock('../../../src/config/feature-flags.js', () => ({
  FEATURE_FLAGS: {
    ENABLE_SOURCE_TRACKING: true, ENABLE_CONFLICT_DETECTION: false, ENABLE_DATA_CONSOLIDATION: true,
    SHADOW_MODE: false, DEBUG_DATA_FLOW: false, ENABLE_EARLY_DETECTION: false, SOURCE_TRACKING_PERCENTAGE: 100,
    CONFLICT_DETECTION_PERCENTAGE: 0, CONSOLIDATION_PERCENTAGE: 100, MAX_CONFLICTS_PER_IPO: 50,
    SOURCE_TRACKING_BATCH_SIZE: 100, ENABLED_SCRAPERS: [], ENABLED_IPO_IDS: [],
  },
  shouldUseFeature: () => true,
  getFeatureStatus: vi.fn(),
  validateFeatureFlags: vi.fn(),
}));

import { runLiveDates, exchangeOrder, isMatchedByCode, isLiveDatesWindowIST, type LiveDatesDeps, type LiveIpoTarget } from '../../../src/scheduler/live-dates-status.js';
import { createOpeningDayWriter } from '../../../src/scheduler/opening-day-discovery.js';
import { LIVE_DATE_FIELDS } from '../../../src/scheduler/live-dates-status.js';
import { DataConsolidationService } from '../../../src/services/data-consolidation-service.js';
import type { BSEListRow } from '../../../src/scrapers/bse-api-scraper.js';
import type { ScrapedIPO } from '../../../src/utils/validators.js';
import { recordCounts, type RecordFacts, type StoredFacts, type StoredKey } from '../../../src/scheduler/live-dates-name-proof.js';
import { createStatusFollower } from '../../../src/scheduler/live-dates-status-follow.js';

const NOW = new Date('2026-09-25T06:00:00Z'); // 11:30 IST
const inert = () =>
  new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : vi.fn(async () => (String(p) === 'findByField' ? null : []))) }) as any;

type Board = 'MAINBOARD' | 'NSE_SME' | 'BSE_SME';
const shape: Record<Board, { segment: string; listingExchanges: string[]; source: 'NSE' | 'BSE' }> = {
  MAINBOARD: { segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'], source: 'NSE' },
  NSE_SME: { segment: 'SME', listingExchanges: ['NSE'], source: 'NSE' },
  BSE_SME: { segment: 'SME', listingExchanges: ['BSE'], source: 'BSE' },
};

function stored(board: Board) {
  return {
    id: '00000000-0000-4000-8000-000000000018',
    slug: 'acme-limited',
    companyName: 'Acme Limited',
    status: 'OPEN',
    openDate: '2026-09-24',
    closeDate: '2026-09-28',
    segment: shape[board].segment,
    listingExchanges: shape[board].listingExchanges,
    offeringType: 'IPO',
    priceRangeMin: 100,
    lotSize: 140,
  } as Record<string, any>;
}

const nseRow = (open: string, close: string, extra: Record<string, unknown> = {}): ScrapedIPO =>
  ({ companyName: 'Acme Limited', openDate: open, closeDate: close, status: 'OPEN', symbol: 'ACME', offeringType: 'IPO', sourceKeys: [], ...extra }) as any;
const bseRow = (open: string, close: string): BSEListRow =>
  ({ Scrip_name: 'Acme Limited', Start_Dt: `${open}T00:00:00`, End_Dt: `${close}T00:00:00`, Status: 'L', IR_flag: 'IPO', IR_FLAG_FULL: 'Book Building', IPO_NO: 9001, Scrip_cd: 5 }) as any;

interface Opts {
  nse?: ScrapedIPO[] | Error;
  bse?: BSEListRow[] | Error;
  held?: string[];
  bind?: boolean;
  target?: Partial<LiveIpoTarget>;
  releaseHeld?: LiveDatesDeps['releaseHeld'];
  sourceOfStored?: 'NSE' | 'BSE';
  byCode?: boolean;
  conflicts?: any;
  /** When given, the real match rule judges the record instead of `byCode`. */
  match?: { symbol?: string | null; keys?: StoredKey[]; facts?: Partial<StoredFacts>; sameNamePages?: number };
  readFacts?: () => Promise<RecordFacts | null>;
  status?: string;
  statusSource?: string;
}

function harness(board: Board, o: Opts = {}) {
  let row = { ...stored(board), ...(o.status ? { status: o.status } : {}) };
  const sets: Array<Record<string, any>> = [];
  const create = vi.fn();
  const ipoRepository = {
    bindSourceKeys: vi.fn(async () => undefined),
    updateReportingHolds: vi.fn(async (_id: string, data: Record<string, any>) => {
      sets.push({ ...data });
      row = { ...row, ...data };
      return { dropped: [] as string[] };
    }),
    create,
  };
  const provenance = ['openDate', 'closeDate', 'status', 'companyName'].map((fieldName) => ({
    fieldName, tableName: 'ipos', rowKey: '',
    source: (fieldName === 'status' && o.statusSource) || (o.sourceOfStored ?? shape[board].source), confidence: 95,
    updatedAt: new Date('2026-09-23T04:00:00Z'),
  }));
  const trackFieldUpdate = vi.fn(async (input: { fieldName: string; source: string }) => {
    const p = provenance.find((x) => x.fieldName === input.fieldName);
    if (p) p.source = input.source;
  });
  const fieldSources = new Proxy({ findByIPOId: vi.fn(async () => provenance), trackFieldUpdate }, {
    get: (t: any, p) => t[p] ?? (p === 'then' ? undefined : vi.fn(async () => (String(p) === 'findByField' ? null : []))),
  }) as any;
  const service = new DataConsolidationService(fieldSources, o.conflicts ?? inert());
  const resolveIpoRow = vi.fn(async () => (o.bind === false ? null : { ...row }));
  const write = createOpeningDayWriter({
    ipoRepository: ipoRepository as any,
    resolveIpoRow,
    inferBoundVia: () => 'KEY',
    withSourceKeyLineage: async <T,>(fn: () => Promise<T>) => fn(),
    noWriteErrorNames: new Set<string>(),
    fieldProtection: {
      isIPOLocked: async () => false,
      filterProtectedFields: async (_i: string, _t: string, data: any) => ({
        filtered: Object.fromEntries(Object.entries(data).filter(([k]) => !(o.held ?? []).includes(k))),
      }),
    },
    consolidateFields: (input: any) => service.consolidateIPOData(input),
    failureRecorder: inert(),
    fieldSources: fieldSources,
    sourceTrackingEnabled: true,
    normalizeName: (n: string) => n.toLowerCase(),
    identitySlug: () => 'acme-limited',
  });
  const answer = <T,>(v: T[] | Error | undefined, fallback: T[]) => async () => {
    if (v instanceof Error) throw v;
    return v ?? fallback;
  };
  const deps: LiveDatesDeps = {
    loadTargets: async () => [
      { ...row, designatedExchange: null, ...o.target } as LiveIpoTarget,
    ],
    fetchNseList: answer<ScrapedIPO>(o.nse, []),
    fetchBseList: answer<BSEListRow>(o.bse, []),
    resolveId: async () => (o.bind === false ? null : row.id),
    matches: async (_id, payload) =>
      o.match
        ? recordCounts({
            readFacts: o.readFacts,
            payload, storedSymbol: o.match.symbol ?? null, keys: o.match.keys ?? [], sameNamePages: o.match.sameNamePages ?? 1,
            row: { companyName: row.companyName, openDate: row.openDate, closeDate: row.closeDate, priceRangeMin: 100, priceRangeMax: 105, lotSize: 140, issueSize: null, ...o.match.facts },
          })
        : (o.byCode ?? true),
    writeDates: (source, payload, ipoId) =>
      write(source, payload, { fields: LIVE_DATE_FIELDS, mayWrite: (r) => r.id === ipoId }),
    followStatus: createStatusFollower({
      readRow: async () => ({ ...row }) as never,
      isLocked: async () => false,
      statusSource: async () => provenance.find((p) => p.fieldName === 'status')?.source ?? null,
      ipoRepository: ipoRepository as never,
      fieldSources,
      sourceTrackingEnabled: true,
    }),
    releaseHeld: o.releaseHeld ?? (async () => ({ holdReleased: false })),
  };
  return { deps, sets, create, row: () => row, trackFieldUpdate };
}

describe('requirement 1.8: a changed date of an open IPO shows after one reading', () => {
  it.each(['MAINBOARD', 'NSE_SME', 'BSE_SME'] as const)('%s: an extended close date is written, and only the date', async (board) => {
    const lists = shape[board].source === 'NSE' ? { nse: [nseRow('2026-09-24', '2026-09-30')] } : { bse: [bseRow('2026-09-24', '2026-09-30')] };
    const h = harness(board, lists);
    const out = await runLiveDates(h.deps, NOW);
    expect(h.sets).toEqual([{ closeDate: '2026-09-30' }]);
    expect(out.written).toHaveLength(1);
    expect(out.failures).toEqual([]);
  });

  it('a changed open date is written', async () => {
    const h = harness('NSE_SME', { nse: [nseRow('2026-09-25', '2026-09-29')] });
    await runLiveDates(h.deps, NOW);
    expect(h.row()).toMatchObject({ openDate: '2026-09-25', closeDate: '2026-09-29', status: 'OPEN', priceRangeMin: 100, lotSize: 140 });
  });

  it('the exchanges differ: the own exchange counts first', async () => {
    const h = harness('MAINBOARD', {
      nse: [nseRow('2026-09-24', '2026-09-30')], bse: [bseRow('2026-09-24', '2026-10-01')],
    });
    await runLiveDates(h.deps, NOW);
    expect(h.row().closeDate).toBe('2026-09-30');
  });

  it('the own exchange list cannot be read: the other exchange does not decide, and the failure is reported', async () => {
    const h = harness('MAINBOARD', { nse: new Error('NSE 403'), bse: [bseRow('2026-09-24', '2026-10-01')] });
    const out = await runLiveDates(h.deps, NOW);
    expect(h.sets).toEqual([]);
    expect(out.failures.join(' ')).toContain('NSE 403');
  });

  it('a BSE one-day window is ignored', async () => {
    const h = harness('BSE_SME', { bse: [bseRow('2026-09-25', '2026-09-25')] });
    await runLiveDates(h.deps, NOW);
    expect(h.sets).toEqual([]);
  });

  it('an NSE one-day window never replaces a longer stored window', async () => {
    const h = harness('NSE_SME', { nse: [nseRow('2026-09-25', '2026-09-25')] });
    await runLiveDates(h.deps, NOW);
    expect(h.sets).toEqual([]);
  });

  it('an NSE one-day window never reaches the admin-hold override (OD-389)', async () => {
    const releaseHeld = vi.fn(async () => ({ holdReleased: false }));
    const h = harness('NSE_SME', { nse: [nseRow('2026-09-24', '2026-09-24')], held: ['closeDate'], releaseHeld });
    await runLiveDates(h.deps, NOW);
    expect(releaseHeld).toHaveBeenCalledWith(expect.any(String), 'closeDate', [{ source: 'NSE', value: null, outcome: 'NOT_AVAILABLE_YET' }]);
  });

  it('a BSE-designated mainboard IPO: the override still ranks NSE first (OD-141)', async () => {
    const releaseHeld = vi.fn(async () => ({ holdReleased: false }));
    const h = harness('MAINBOARD', {
      nse: [nseRow('2026-09-24', '2026-09-28')], bse: [bseRow('2026-09-24', '2026-09-30')],
      target: { designatedExchange: 'BSE' }, releaseHeld,
    });
    await runLiveDates(h.deps, NOW);
    expect(releaseHeld).toHaveBeenCalledWith(expect.any(String), 'closeDate', [
      { source: 'NSE', value: '2026-09-28', outcome: 'SUPPLIED' },
      { source: 'BSE', value: '2026-09-30', outcome: 'SUPPLIED' },
    ]);
  });

  it('a row that binds to no stored IPO creates nothing', async () => {
    const h = harness('NSE_SME', { nse: [nseRow('2026-09-24', '2026-09-30')], bind: false });
    await runLiveDates(h.deps, NOW);
    expect(h.create).not.toHaveBeenCalled();
    expect(h.sets).toEqual([]);
  });

  it('an open IPO on neither list changes nothing and is named once', async () => {
    const h = harness('NSE_SME', { nse: [], bse: [] });
    const out = await runLiveDates(h.deps, NOW);
    expect(h.sets).toEqual([]);
    expect(out.onNoList).toEqual(['Acme Limited']);
  });

  it('an admin-held date the exchange still states as before is kept', async () => {
    const releaseHeld = vi.fn(async (_id: string, field: string, answers: any) => ({
      holdReleased: field === 'closeDate' && decideExchangeOverride({ adminValue: '2026-09-29', exchangeAtSave: { NSE: '2026-09-28' }, answers }).kind === 'REPLACE',
    }));
    const h = harness('NSE_SME', { nse: [nseRow('2026-09-24', '2026-09-28')], held: ['closeDate'], releaseHeld });
    await runLiveDates(h.deps, NOW);
    expect(h.sets).toEqual([]);
  });

  it('a newer exchange date replaces an admin-held date through the override (which alerts)', async () => {
    const releaseHeld = vi.fn(async (_id: string, field: string, answers: any) => ({
      holdReleased: field === 'closeDate' && decideExchangeOverride({ adminValue: '2026-09-28', exchangeAtSave: { NSE: '2026-09-28' }, answers }).kind === 'REPLACE',
    }));
    const h = harness('NSE_SME', { nse: [nseRow('2026-09-24', '2026-09-30')], held: ['closeDate'], releaseHeld });
    const out = await runLiveDates(h.deps, NOW);
    expect(out.adminReplaced).toEqual([{ companyName: 'Acme Limited', field: 'closeDate' }]);
    expect(releaseHeld).toHaveBeenCalledWith(expect.any(String), 'closeDate', [{ source: 'NSE', value: '2026-09-30', outcome: 'SUPPLIED' }]);
  });

  it('no open IPO: no list is read', async () => {
    const h = harness('NSE_SME');
    const fetchNseList = vi.fn(async () => []);
    await runLiveDates({ ...h.deps, loadTargets: async () => [], fetchNseList }, NOW);
    expect(fetchNseList).not.toHaveBeenCalled();
  });
});

describe('a date a website stored first', () => {
  it('an identical exchange value does not re-stamp provenance (OD-73)', async () => {
    const h = harness('NSE_SME', { nse: [nseRow('2026-09-24', '2026-09-28')], sourceOfStored: 'CHITTORGARH' as never });
    await runLiveDates(h.deps, NOW);
    expect(h.trackFieldUpdate).not.toHaveBeenCalled();
  });

  it('a later extension by the exchange still shows', async () => {
    const lists = [nseRow('2026-09-24', '2026-09-28')];
    const h = harness('NSE_SME', { nse: lists, sourceOfStored: 'CHITTORGARH' as never });
    await runLiveDates(h.deps, NOW);
    lists[0] = nseRow('2026-09-24', '2026-09-30');
    await runLiveDates(h.deps, NOW);
    expect(h.row().closeDate).toBe('2026-09-30');
  });
});

describe('T-328: the first exchange reading already differs from the stored date', () => {
  const changed = { nse: [nseRow('2026-09-24', '2026-09-30')] };

  it('replaces a Chittorgarh date on the first reading when matched by exchange code', async () => {
    const h = harness('NSE_SME', { ...changed, sourceOfStored: 'CHITTORGARH' as never });
    await runLiveDates(h.deps, NOW);
    expect(h.sets).toEqual([{ closeDate: '2026-09-30' }]);
  });

  it('keeps holding for a name-only match', async () => {
    const h = harness('NSE_SME', { ...changed, sourceOfStored: 'CHITTORGARH' as never, byCode: false });
    await runLiveDates(h.deps, NOW);
    expect(h.sets).toEqual([]);
  });

  it('replaces a date from the offer document: the exchange is higher in the order', async () => {
    const h = harness('NSE_SME', { ...changed, sourceOfStored: 'DRHP' as never });
    await runLiveDates(h.deps, NOW);
    expect(h.sets).toEqual([{ closeDate: '2026-09-30' }]);
  });

  it('closes the open hold row for the date it replaces', async () => {
    const resolveConflict = vi.fn(async () => undefined);
    const conflicts = new Proxy(
      {
        findUnresolvedForIPO: vi.fn(async () => [
          { id: 'c1', tableName: 'ipos', rowKey: '', fieldName: 'closeDate', source1: 'CHITTORGARH', source2: 'NSE', value2: '2026-09-30', resolutionReason: 'HELD_DISPUTED_HIGH_VALUE_LIVE', detectedAt: new Date('2026-09-01T00:00:00Z') },
        ]),
        resolveConflict,
      },
      { get: (t: any, p) => t[p] ?? (p === 'then' ? undefined : vi.fn(async () => [])) }
    );
    const h = harness('NSE_SME', { ...changed, sourceOfStored: 'CHITTORGARH' as never, conflicts });
    await runLiveDates(h.deps, NOW);
    expect(h.sets).toEqual([{ closeDate: '2026-09-30' }]);
    expect(resolveConflict).toHaveBeenCalledWith('c1', expect.objectContaining({ resolvedSource: 'NSE' }));
  });

  it('a name-only match that agrees does not take the date over', async () => {
    const lists = [nseRow('2026-09-24', '2026-09-28')];
    const h = harness('NSE_SME', { nse: lists, sourceOfStored: 'CHITTORGARH' as never, byCode: false });
    await runLiveDates(h.deps, NOW);
    lists[0] = nseRow('2026-09-24', '2026-09-30');
    await runLiveDates(h.deps, NOW);
    expect(h.sets).toEqual([]);
  });

  it('a match by code is a symbol or an active stored key, never the name', () => {
    const p = { symbol: 'ACME', sourceKeys: [{ source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: '9001' }] } as never;
    expect(isMatchedByCode(p, 'acme', [])).toBe(true);
    expect(isMatchedByCode(p, null, [{ source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: '9001', state: 'ACTIVE' }])).toBe(true);
    expect(isMatchedByCode(p, null, [{ source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: '9001', state: 'DISPUTED' }])).toBe(false);
    expect(isMatchedByCode(p, 'OTHER', [])).toBe(false);
  });
});

describe('when the step runs and whom it believes', () => {
  it.each([
    ['09:59', false], ['10:00', true], ['18:30', true], ['18:35', true], ['19:00', true], ['19:35', true], ['19:59', true], ['20:00', false], ['23:35', false],
  ])('%s IST -> %s', (time, expected) => {
    expect(isLiveDatesWindowIST(new Date(`2026-09-25T${time}:00+05:30`))).toBe(expected);
  });

  it('orders the exchanges: designated, else the only venue, else NSE', () => {
    expect(exchangeOrder({ segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'], designatedExchange: 'BSE' })).toEqual(['BSE', 'NSE']);
    expect(exchangeOrder({ segment: 'SME', listingExchanges: ['BSE'], designatedExchange: null })).toEqual(['BSE']);
    expect(exchangeOrder({ segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'], designatedExchange: null })).toEqual(['NSE', 'BSE']);
    expect(exchangeOrder({ segment: null, listingExchanges: null, designatedExchange: null })).toEqual(['NSE', 'BSE']);
  });
});

describe('a change of exactly one day (the T-328 tie-break does not win)', () => {
  const website = { sourceOfStored: 'CHITTORGARH' as never };
  it.each([
    ['MAINBOARD close +1', 'MAINBOARD', '2026-09-24', '2026-09-29', website],
    ['NSE SME close +1', 'NSE_SME', '2026-09-24', '2026-09-29', website],
    ['open -1', 'MAINBOARD', '2026-09-23', '2026-09-28', website],
    ['both dates +1', 'MAINBOARD', '2026-09-25', '2026-09-29', website],
    ['stored BSE date on an NSE+BSE issue', 'MAINBOARD', '2026-09-24', '2026-09-29', { sourceOfStored: 'BSE' as const }],
  ] as const)('%s shows', async (_label, board, open, close, extra) => {
    const h = harness(board, { nse: [nseRow(open, close)], ...extra });
    await runLiveDates(h.deps, NOW);
    expect(h.row()).toMatchObject({ openDate: open, closeDate: close });
  });

  it('a date from the offer document gives way to the exchange', async () => {
    const h = harness('NSE_SME', { nse: [nseRow('2026-09-24', '2026-09-29')], sourceOfStored: 'DRHP' as never });
    await runLiveDates(h.deps, NOW);
    expect(h.sets).toEqual([{ closeDate: '2026-09-29' }]);
  });
});

describe('a key bound by NAME counts only with a second proof', () => {
  const key = (boundVia: string): StoredKey => ({ source: 'NSE', keyType: 'NSE_ISSUE', keyValue: 'X1', state: 'ACTIVE', boundVia });
  const keys = { sourceKeys: [{ source: 'NSE', keyType: 'NSE_ISSUE', keyValue: 'X1' }] };
  const band = { priceRangeMin: 100, priceRangeMax: 105 };
  const named = (extra: Record<string, unknown> = {}) => ({ match: { keys: [key('NAME')], ...extra }, sourceOfStored: 'CHITTORGARH' as never });
  const run = async (board: Board, open: string, close: string, record: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const h = harness(board, { nse: [nseRow(open, close, { symbol: undefined, ...keys, ...record })], ...named(extra) });
    const out = await runLiveDates(h.deps, NOW);
    return { h, out };
  };

  it('same name, price and open date: the one-day change shows', async () => {
    const { h } = await run('NSE_SME', '2026-09-24', '2026-09-29', band);
    expect(h.row().closeDate).toBe('2026-09-29');
  });

  it('BSE SME with a NAME key: a one-day change shows', async () => {
    const h = harness('BSE_SME', {
      bse: [bseRow('2026-09-24', '2026-09-29')], sourceOfStored: 'CHITTORGARH' as never,
      match: { keys: [{ source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: '9001', state: 'ACTIVE', boundVia: 'NAME' }] },
      readFacts: async () => band,
    });
    await runLiveDates(h.deps, NOW);
    expect(h.row().closeDate).toBe('2026-09-29');
  });

  it.each([
    ['another price', { priceRangeMin: 200, priceRangeMax: 210 }, {}],
    ['no price on the record', {}, {}],
    ['two pages of that name', band, { sameNamePages: 2 }],
    ['another company name', { ...band, companyName: 'Acme Foods Limited' }, {}],
  ])('held: %s', async (_label, record, extra) => {
    const { h } = await run('NSE_SME', '2026-09-24', '2026-09-29', record, extra);
    expect(h.sets).toEqual([]);
  });

  it('both dates changed: an equal lot size stands in', async () => {
    const { h } = await run('NSE_SME', '2026-09-25', '2026-09-29', { ...band, lotSize: 140 });
    expect(h.row()).toMatchObject({ openDate: '2026-09-25', closeDate: '2026-09-29' });
  });

  it('both dates changed and no second equal fact: nothing changes, one report line', async () => {
    const { h, out } = await run('NSE_SME', '2026-09-25', '2026-09-29', band);
    expect(h.sets).toEqual([]);
    expect(out.heldNameOnly).toEqual(['Acme Limited (NSE): 2026-09-25 to 2026-09-29']);
    expect(out.failures).toEqual([]);
  });

  it.each([
    ['fails', async () => { throw new Error('BSE detail 500'); }],
    ['never answers', () => new Promise<never>(() => undefined)],
  ])("the other exchange's detail read %s: the own exchange's date still shows", async (_label, readFacts) => {
    const h = harness('MAINBOARD', {
      nse: [nseRow('2026-09-24', '2026-09-30')], bse: [bseRow('2026-09-24', '2026-10-01')],
      match: { symbol: 'ACME' }, readFacts: readFacts as never,
    });
    const bseOnly = h.deps.matches;
    h.deps.matches = async (id, p) => (p.listingExchange === 'BSE' ? (await (readFacts as () => Promise<unknown>)(), true) : bseOnly(id, p));
    const out = await runLiveDates(h.deps, NOW, 600);
    expect(h.row().closeDate).toBe('2026-09-30');
    expect(out.failures.join(' ')).toContain('BSE Acme Limited');
  });

  it('an exchange code needs no detail read', async () => {
    const readFacts = vi.fn(async () => null);
    const h = harness('NSE_SME', { nse: [nseRow('2026-09-24', '2026-09-29')], match: { symbol: 'ACME' }, readFacts });
    await runLiveDates(h.deps, NOW);
    expect(h.row().closeDate).toBe('2026-09-29');
    expect(readFacts).not.toHaveBeenCalled();
  });

  it('a name-only match never reaches the admin-hold override', async () => {
    const releaseHeld = vi.fn(async () => ({ holdReleased: false }));
    const h = harness('NSE_SME', { nse: [nseRow('2026-09-24', '2026-09-30', { symbol: undefined })], byCode: false, releaseHeld });
    await runLiveDates(h.deps, NOW);
    expect(releaseHeld).toHaveBeenCalledWith(expect.any(String), 'closeDate', [{ source: 'NSE', value: null, outcome: 'NOT_AVAILABLE_YET' }]);
  });
});

describe('the status follows the exchange dates in the same wake (requirement 1.5)', () => {
  const website = { sourceOfStored: 'CHITTORGARH' as never, statusSource: 'CHITTORGARH' };

  it('closed today, the exchange extends by one day: OPEN again', async () => {
    const h = harness('NSE_SME', { ...website, status: 'CLOSED', nse: [nseRow('2026-09-23', '2026-09-26')], target: {} });
    h.row().closeDate = '2026-09-25';
    await runLiveDates(h.deps, NOW);
    expect(h.row()).toMatchObject({ closeDate: '2026-09-26', status: 'OPEN' });
  });

  it('postponed by one day over website dates: UPCOMING', async () => {
    const h = harness('NSE_SME', { ...website, nse: [nseRow('2026-09-26', '2026-09-29')], status: 'OPEN' });
    await runLiveDates(h.deps, NOW);
    expect(h.row()).toMatchObject({ openDate: '2026-09-26', status: 'UPCOMING' });
  });

  it.each([
    ['an admin status', { status: 'CLOSED', statusSource: 'ADMIN' }, 'CLOSED'],
    ['a withdrawn IPO', { status: 'WITHDRAWN' }, 'WITHDRAWN'],
    ['a listed IPO', { status: 'LISTED' }, 'LISTED'],
  ])('%s stays', async (_label, extra, kept) => {
    const h = harness('NSE_SME', { sourceOfStored: 'CHITTORGARH' as never, ...extra, nse: [nseRow('2026-09-24', '2026-09-30')] });
    await runLiveDates(h.deps, NOW);
    expect(h.row().status).toBe(kept);
  });

  it('closed on its own close day with unchanged dates stays closed', async () => {
    const h = harness('NSE_SME', { sourceOfStored: 'NSE', status: 'CLOSED', nse: [nseRow('2026-09-24', '2026-09-25')] });
    h.row().closeDate = '2026-09-25';
    await runLiveDates(h.deps, NOW);
    expect(h.row().status).toBe('CLOSED');
  });
});
