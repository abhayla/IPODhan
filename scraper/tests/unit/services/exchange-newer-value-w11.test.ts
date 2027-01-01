/**
 * Requirement 11.1 (W11): a changed value from NSE or BSE replaces the value the same exchange gave,
 * only for a record proven to be the IPO. Every case runs the real `consolidateIPOData`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { noteExchangeRevisionProof, withSourceKeyLineage } from '@ipodhan/shared/repositories';
import { DataConsolidationService } from '../../../src/services/data-consolidation-service.js';

vi.mock('../../../src/config/feature-flags.js', () => ({
  FEATURE_FLAGS: {
    ENABLE_SOURCE_TRACKING: true, ENABLE_CONFLICT_DETECTION: true, ENABLE_DATA_CONSOLIDATION: true,
    SHADOW_MODE: false, DEBUG_DATA_FLOW: false, ENABLE_EARLY_DETECTION: false,
    SOURCE_TRACKING_PERCENTAGE: 100, CONFLICT_DETECTION_PERCENTAGE: 100, CONSOLIDATION_PERCENTAGE: 100,
    MAX_CONFLICTS_PER_IPO: 50, SOURCE_TRACKING_BATCH_SIZE: 100, ENABLED_SCRAPERS: [], ENABLED_IPO_IDS: [],
  },
  shouldUseFeature: () => true,
  getFeatureStatus: vi.fn(), validateFeatureFlags: vi.fn(), logFeatureFlags: vi.fn(),
}));

const logged = vi.fn(async () => ({}));
const conflicts = {
  logConflict: logged, upsertConflict: logged, autoResolveConverged: async () => 0,
  findUnresolvedForIPO: async () => [], findByIPO: async () => [], resolveConflict: async () => ({}),
} as any;

type Exchange = 'NSE' | 'BSE';
interface Case {
  source?: Exchange;
  stored: Record<string, unknown>;
  incoming: Record<string, unknown>;
  status?: string;
  segment?: 'MAINBOARD' | 'SME';
  exchanges?: string[];
  listingDate?: string | null;
  proven?: boolean;
  table?: string;
  ipoRow?: { status: string; listingDate: string | null };
  holder?: string;
  /** Fields held by another source than `holder`. */
  holders?: Record<string, string>;
}

async function run(c: Case) {
  const table = c.table ?? 'ipos';
  const source = c.source ?? 'NSE';
  const rows = Object.entries(c.stored).map(([fieldName, value]) => ({
    ipoId: 'i1', tableName: table, rowKey: '', fieldName, value, source: c.holders?.[fieldName] ?? c.holder ?? source, confidence: 100,
    dataLineage: null, previousValue: null, previousSource: null,
    updatedAt: new Date('2026-12-20T00:00:00Z'), createdAt: new Date('2026-12-20T00:00:00Z'),
  }));
  const db = c.ipoRow ? { execute: async () => ({ rows: [c.ipoRow] }) } : undefined;
  const service = new DataConsolidationService(
    { findByIPOId: async () => rows, trackFieldUpdate: async () => ({}), findByField: async () => null, db } as any,
    conflicts
  );
  const result = await withSourceKeyLineage(async () => {
    if (c.proven !== false) noteExchangeRevisionProof('i1');
    return service.consolidateIPOData({
      ipoId: 'i1',
      tableName: table as any,
      source,
      incomingData: c.incoming,
      existingData: table === 'ipos'
        ? {
            status: c.status ?? 'CLOSED', segment: c.segment ?? 'MAINBOARD',
            listingExchanges: c.exchanges ?? [source], offeringType: 'IPO', companyName: 'Alpha Pumps Limited',
            listingDate: c.listingDate ?? null, ...c.stored,
          }
        : { ...c.stored },
      scrapedAt: new Date('2026-12-30T06:00:00Z'),
    } as any);
  });
  const value = (f: string) => (f in result.consolidatedData ? result.consolidatedData[f] : c.stored[f]);
  return { value, result };
}

const BOARDS = [
  ['MAINBOARD', 'NSE'],
  ['MAINBOARD', 'BSE'],
  ['SME', 'NSE'],
  ['SME', 'BSE'],
] as const;

const CHANGES: Array<[string, unknown, unknown]> = [
  ['faceValue', 10, 5],
  ['companyDescription', 'A company that makes industrial pumps in India', 'A company that makes pumps and valves in India'],
  ['isin', 'INE000A01010', 'INE111B01011'],
  ['symbol', 'ALPHA', 'ALPHAPUMPS'],
  ['registrar', 'KFin Technologies Limited', 'Link Intime India Private Limited'],
  ['leadManagers', ['Axis Capital Limited'], ['ICICI Securities Limited']],
];

beforeEach(() => logged.mockClear());

describe('W11-11.1: an exchange replaces its own earlier value', () => {
  for (const [segment, source] of BOARDS) {
    for (const status of ['UPCOMING', 'OPEN', 'CLOSED', 'LISTED']) {
      const base = { source, segment, status, listingDate: status === 'LISTED' ? '2026-12-28' : null };
      it.each(CHANGES)(`${segment} ${source} ${status}: %s`, async (field, before, after) => {
        const { value } = await run({ ...base, stored: { [field]: before }, incoming: { [field]: after } });
        expect(value(field)).toEqual(after);
      });

      it(`${segment} ${source} ${status}: a lot moves when the record repeats the stored band`, async () => {
        const band = { priceRangeMin: 100, priceRangeMax: 120 };
        const { value } = await run({ ...base, stored: { ...band, lotSize: 1200 }, incoming: { ...band, lotSize: 1000 } });
        expect(value('lotSize')).toBe(1000);
      });

      it.each(CHANGES)(`${segment} ${source} ${status}: an unproven record keeps %s`, async (field, before, after) => {
        const { value } = await run({ ...base, proven: false, stored: { [field]: before }, incoming: { [field]: after } });
        expect(value(field)).toEqual(before);
      });
    }
  }

  it('a child-table field is refreshed using the status read from the IPO row', async () => {
    const { value } = await run({
      table: 'anchor_investors', stored: { bidDate: '2026-12-10' }, incoming: { bidDate: '2026-12-11' },
      ipoRow: { status: 'OPEN', listingDate: null },
    });
    expect(value('bidDate')).toBe('2026-12-11');
  });
});

describe('W11-11.1: what an exchange still cannot do', () => {
  const name = 'Alpha Pumps Limited';
  it.each([
    ['blank', 'faceValue', 10, null],
    ['empty text', 'isin', 'INE000A01010', ''],
    ['zero', 'faceValue', 10, 0],
    ['empty list', 'leadManagers', ['Axis Capital Limited'], []],
    ['shorter list', 'leadManagers', ['Axis Capital Limited', 'ICICI Securities Limited'], ['Axis Capital Ltd']],
    ['segment', 'segment', 'SME', 'MAINBOARD'],
    ['offering type', 'offeringType', 'RIGHTS', 'IPO'],
    ['issue size', 'issueSize', 5_000_000_000, 4_000_000_000],
  ])('%s', async (_label, field, before, after) => {
    const { value } = await run({ stored: { [field]: before }, incoming: { [field]: after } });
    expect(value(field)).toEqual(before);
  });

  it('the same value twice writes no new value and no difference', async () => {
    const { value } = await run({ stored: { faceValue: 10 }, incoming: { faceValue: 10 } });
    expect(value('faceValue')).toBe(10);
    expect(logged).not.toHaveBeenCalled();
  });

  it.each([
    ['a lot with no band in the record', { lotSize: 1000 }],
    ['a lot with one band end', { lotSize: 1000, priceRangeMax: 120 }],
    ['a lot beside a different band that is held', { lotSize: 1000, priceRangeMin: 110, priceRangeMax: 130 }],
  ])('%s does not move', async (_label, incoming) => {
    for (const status of ['UPCOMING', 'OPEN', 'CLOSED']) {
      const { value } = await run({
        status, stored: { priceRangeMin: 100, priceRangeMax: 120, lotSize: 1200 }, incoming,
        holders: { priceRangeMin: 'DRHP', priceRangeMax: 'DRHP' },
      });
      expect(value('lotSize')).toBe(1200);
    }
  });

  it.each(['ADMIN', 'DRHP'])('a value held by %s is not replaced by NSE as its own', async (holder) => {
    const { value } = await run({ holder, exchanges: ['NSE', 'BSE'], stored: { faceValue: 10 }, incoming: { faceValue: 5 } });
    expect(value('faceValue')).toBe(10);
  });

  it.each([
    ['listed 7 days ago', '2026-12-23'],
    ['listed, date unknown', null],
  ])('an IPO %s keeps its value', async (_label, listingDate) => {
    const { value } = await run({ status: 'LISTED', listingDate, stored: { faceValue: 10 }, incoming: { faceValue: 5 } });
    expect(value('faceValue')).toBe(10);
  });

  it('an unproven record cannot rename the company', async () => {
    const { value } = await run({
      proven: false, stored: { companyName: name }, incoming: { companyName: 'Beta Valves Limited' },
    });
    expect(value('companyName')).toBe(name);
  });
});
