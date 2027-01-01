/**
 * W11-02 / requirement 11.1: a later offer document's changed value replaces the value an earlier
 * offer document gave. A blank, the same value, and an older, weaker or unknown document never do.
 * Every case runs the real `consolidateIPOData`; only the repositories are fakes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DataConsolidationOrchestrator } from '../../../src/services/data-consolidation-orchestrator.js';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags.js';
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

type DocType = 'DRHP' | 'RHP' | 'PRICE_BAND_AD' | 'PROSPECTUS' | 'ANCHOR_ALLOCATION_REPORT';
interface Case {
  stored: Record<string, unknown>;
  incoming: Record<string, unknown>;
  status?: string;
  segment?: 'MAINBOARD' | 'SME';
  exchanges?: string[];
  listingDate?: string | null;
  table?: string;
  storedDoc?: DocType | null;
  incomingDoc?: DocType | null;
  storedDocId?: string | null;
  incomingDocId?: string | null;
  filed?: [string | null, string | null];
  /** Row read from `ipos` for a child-table write. */
  ipoRow?: { status: string; listingDate: string | null };
}

async function run(c: Case) {
  const table = c.table ?? 'ipos';
  const storedDoc = c.storedDoc === undefined ? 'RHP' : c.storedDoc;
  const incomingDoc = c.incomingDoc === undefined ? 'PROSPECTUS' : c.incomingDoc;
  const storedId = c.storedDocId === undefined ? 'd1' : c.storedDocId;
  const incomingId = c.incomingDocId === undefined ? 'd2' : c.incomingDocId;
  const rows = Object.entries(c.stored).map(([fieldName, value]) => ({
    ipoId: 'i1', tableName: table, rowKey: '', fieldName, value, source: 'DRHP', confidence: 100,
    dataLineage: storedDoc ? { docType: storedDoc, documentId: storedId } : null,
    previousValue: null, previousSource: null,
    updatedAt: new Date('2026-12-20T00:00:00Z'), createdAt: new Date('2026-12-20T00:00:00Z'),
  }));
  const db = c.ipoRow ? { execute: async () => ({ rows: [c.ipoRow] }) } : undefined;
  const service = new DataConsolidationService(
    { findByIPOId: async () => rows, trackFieldUpdate: async () => ({}), findByField: async () => null, db } as any,
    conflicts
  );
  const [fs, fi] = c.filed ?? ['2026-12-01', '2026-12-15'];
  const result = await service.consolidateIPOData({
    ipoId: 'i1',
    tableName: table as any,
    source: 'DRHP',
    incomingData: c.incoming,
    existingData: table === 'ipos'
      ? {
          status: c.status ?? 'CLOSED', segment: c.segment ?? 'MAINBOARD',
          listingExchanges: c.exchanges ?? (c.segment === 'SME' ? ['NSE'] : ['NSE', 'BSE']),
          offeringType: 'IPO', companyName: 'Alpha Pumps Limited',
          listingDate: c.listingDate ?? null, ...c.stored,
        }
      : { ...c.stored },
    scrapedAt: new Date('2026-12-30T06:00:00Z'),
    docType: incomingDoc ?? undefined,
    incomingLineage: incomingDoc ? { docType: incomingDoc, documentId: incomingId } : undefined,
    documentFilingDates: async () => new Map([['d1', fs], ['d2', fi]]),
  } as any);
  const value = (f: string) => (f in result.consolidatedData ? result.consolidatedData[f] : c.stored[f]);
  return { value, result };
}

const BOARDS = [
  ['MAINBOARD', ['NSE', 'BSE']],
  ['SME', ['NSE']],
  ['SME', ['BSE']],
] as const;

const CHANGES: Array<[string, unknown, unknown]> = [
  ['faceValue', 10, 5],
  ['companyName', 'Alpha Pumps Limited', 'Alpha Pumps and Valves Limited'],
  ['sector', 'Pumps', 'Valves'],
  ['companyDescription', 'A company that makes industrial pumps in India', 'A company that makes pumps and valves in India'],
  ['isin', 'INE000A01010', 'INE111B01011'],
  ['registrar', 'KFin Technologies Limited', 'Link Intime India Private Limited'],
  ['lotSize', 100, 120],
  ['allotmentDate', '2027-01-16', '2027-01-18'],
  ['openDate', '2027-01-11', '2027-01-12'],
  ['leadManagers', ['Axis Capital Limited'], ['ICICI Securities Limited']],
];

beforeEach(() => logged.mockClear());

describe('W11-02: a later offer document replaces its own earlier value', () => {
  for (const [segment, exchanges] of BOARDS) {
    for (const status of ['UPCOMING', 'OPEN', 'CLOSED', 'LISTED']) {
      it.each(CHANGES)(`${segment} ${exchanges} ${status}: %s`, async (field, before, after) => {
        const dates = field === 'openDate' ? { closeDate: '2027-01-14' } : {};
        const { value } = await run({
          stored: { [field]: before, ...dates }, incoming: { [field]: after, ...dates },
          status, segment, exchanges: [...exchanges],
          // The lot is price-dependent: the later document that may move it is the price band advert (§1).
          ...(field === 'lotSize' ? { incomingDoc: 'PRICE_BAND_AD' as const } : {}),
          listingDate: status === 'LISTED' ? '2026-12-28' : null,
        });
        expect(value(field)).toEqual(after);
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

  it('a band moved by a later filing is not held while the issue is open', async () => {
    const { value } = await run({
      status: 'OPEN', storedDoc: 'RHP', incomingDoc: 'PRICE_BAND_AD',
      stored: { priceRangeMin: 100, priceRangeMax: 120 }, incoming: { priceRangeMin: 110, priceRangeMax: 130 },
    });
    expect([value('priceRangeMin'), value('priceRangeMax')]).toEqual([110, 130]);
  });

  it('the same document read again replaces what it gave before', async () => {
    const { value } = await run({
      stored: { faceValue: 10 }, incoming: { faceValue: 5 }, storedDoc: 'RHP', incomingDoc: 'RHP', incomingDocId: 'd1',
    });
    expect(value('faceValue')).toBe(5);
  });

  it('a second anchor report replaces the first: it is not an offer document', async () => {
    const { value } = await run({
      table: 'anchor_investors', stored: { bidDate: '2026-12-10' }, incoming: { bidDate: '2026-12-11' },
      storedDoc: 'ANCHOR_ALLOCATION_REPORT', incomingDoc: 'ANCHOR_ALLOCATION_REPORT', storedDocId: null, incomingDocId: null,
      ipoRow: { status: 'OPEN', listingDate: null },
    });
    expect(value('bidDate')).toBe('2026-12-11');
  });
});

describe('W11-02: what must stay refused', () => {
  const keptAndListed = async (c: Case, field: string) => {
    const { value } = await run(c);
    expect(value(field)).toEqual(c.stored[field]);
    expect(logged).toHaveBeenCalled();
  };
  const kept = async (c: Case, field: string) => {
    const { value } = await run(c);
    expect(value(field)).toEqual(c.stored[field]);
  };

  it.each([null, '', []])('a blank (%j) changes nothing', async (blank) => {
    await kept({ stored: { leadManagers: ['Axis Capital Limited'] }, incoming: { leadManagers: blank } }, 'leadManagers');
  });

  it('a shorter lead-manager list is kept and listed', async () => {
    await keptAndListed({
      stored: { leadManagers: ['Axis Capital Limited', 'ICICI Securities Limited'] },
      incoming: { leadManagers: ['Axis Capital Ltd.'] },
    }, 'leadManagers');
  });

  it('fewer firms hidden by new spellings is kept and listed', async () => {
    await keptAndListed({
      stored: { leadManagers: ['Axis Capital Limited', 'ICICI Securities Limited'] },
      incoming: { leadManagers: ['Axis Capital Limited', 'AXIS CAPITAL LTD'] },
    }, 'leadManagers');
  });

  it('a shorter list of objects of the issue is kept and listed', async () => {
    await keptAndListed({
      stored: { objectives: ['Repayment of borrowings', 'Capital expenditure'] },
      incoming: { objectives: ['Capital expenditure for a plant'] },
    }, 'objectives');
  });

  it('a prospectus is not replaced by a later-read draft', async () => {
    await kept({ stored: { faceValue: 10 }, incoming: { faceValue: 5 }, storedDoc: 'PROSPECTUS', incomingDoc: 'DRHP' }, 'faceValue');
  });

  it('an older filing of the same type is kept', async () => {
    await kept({
      stored: { faceValue: 10 }, incoming: { faceValue: 5 }, storedDoc: 'RHP', incomingDoc: 'RHP',
      filed: ['2026-12-15', '2026-12-01'],
    }, 'faceValue');
  });

  it.each([
    [[null, '2026-12-15']],
    [['2026-12-01', null]],
    [['2026-12-01', '2026-12-01']],
  ] as Array<[[string | null, string | null]]>)('same type, filing dates %j give no order: kept and listed', async (filed) => {
    await keptAndListed({ stored: { faceValue: 10 }, incoming: { faceValue: 5 }, storedDoc: 'RHP', incomingDoc: 'RHP', filed }, 'faceValue');
  });

  it.each(['faceValue', 'preIpoEps'])('unknown document type: %s is kept and listed', async (field) => {
    const table = field === 'preIpoEps' ? 'financial_data' : 'ipos';
    await keptAndListed({ table, stored: { [field]: 10 }, incoming: { [field]: 5 }, storedDoc: null }, field);
    await keptAndListed({ table, stored: { [field]: 10 }, incoming: { [field]: 5 }, incomingDoc: null }, field);
  });

  it.each([
    ['LISTED', '2026-12-23'],
    ['LISTED', null],
    ['WITHDRAWN', null],
  ] as Array<[string, string | null]>)('%s with listing date %s keeps the earlier rule', async (status, listingDate) => {
    await kept({ status, listingDate, stored: { companyName: 'Alpha Pumps Limited', allotmentDate: '2027-01-16' }, incoming: { allotmentDate: '2027-01-18' } }, 'allotmentDate');
  });

  it('a child-table field of an IPO listed long ago keeps the earlier rule', async () => {
    await kept({
      table: 'anchor_investors', stored: { bidDate: '2026-12-10' }, incoming: { bidDate: '2026-12-11' },
      ipoRow: { status: 'LISTED', listingDate: '2026-11-01' },
    }, 'bidDate');
  });

  const EARLIER_ADVERT: Case = {
    storedDoc: 'RHP', incomingDoc: 'PRICE_BAND_AD', filed: ['2026-12-15', '2026-11-01'],
    stored: { priceRangeMin: 100, priceRangeMax: 120 }, incoming: { priceRangeMin: 80, priceRangeMax: 90 },
  };

  it('an advert filed before the RHP does not move a live band', async () => {
    await kept({ ...EARLIER_ADVERT, status: 'OPEN' }, 'priceRangeMin');
  });

  // 2B.5 ranks an advert above an RHP for price; the filing date orders only two documents of one rank.
  it('once bidding is over the document type ranks an earlier-filed advert above the RHP', async () => {
    const { value } = await run({ ...EARLIER_ADVERT, status: 'CLOSED' });
    expect(value('priceRangeMin')).toBe(80);
  });

  it('one band end from a later document does not move a live band', async () => {
    await kept({
      status: 'OPEN', stored: { priceRangeMin: 100, priceRangeMax: 120 }, incoming: { priceRangeMin: 110 },
      incomingDoc: 'PRICE_BAND_AD',
    }, 'priceRangeMin');
  });

  it('a reversed band from a later document does not move a live band', async () => {
    await kept({
      status: 'OPEN', stored: { priceRangeMin: 100, priceRangeMax: 120 }, incoming: { priceRangeMin: 130, priceRangeMax: 110 },
      incomingDoc: 'PRICE_BAND_AD',
    }, 'priceRangeMin');
  });

  it('a live band is held when a filing date is missing', async () => {
    await kept({
      status: 'OPEN', stored: { priceRangeMin: 100, priceRangeMax: 120 }, incoming: { priceRangeMin: 110, priceRangeMax: 130 },
      incomingDoc: 'PRICE_BAND_AD', filed: [null, '2026-12-15'],
    }, 'priceRangeMin');
  });
});

// Review B1: the child-table door (ipo_details, ipo_valuation, financial_statements) often names no
// document id and passes no filing-date reader. There a document is judged as before W11-02.
describe('W11-02: child rows written through consolidatedUpsertChildRows', () => {
  const flags = ['ENABLE_CHILD_TABLE_CONSOLIDATION', 'ENABLE_DATA_CONSOLIDATION', 'ENABLE_SOURCE_TRACKING', 'CONSOLIDATION_PERCENTAGE'] as const;
  const original = Object.fromEntries(flags.map((f) => [f, (FEATURE_FLAGS as any)[f]]));
  beforeEach(() => {
    Object.assign(FEATURE_FLAGS, { ENABLE_CHILD_TABLE_CONSOLIDATION: true, ENABLE_DATA_CONSOLIDATION: true, ENABLE_SOURCE_TRACKING: true, CONSOLIDATION_PERCENTAGE: 100 });
  });
  afterEach(() => { Object.assign(FEATURE_FLAGS, original); });

  async function write(opts: { table: 'ipo_details' | 'financial_statements'; field: string; docType: DocType; storedId?: string; incomingId?: string }) {
    const rowKey = opts.table === 'ipo_details' ? '' : '2026:RESTATED';
    const stored = {
      ipoId: 'i1', tableName: opts.table, rowKey, fieldName: opts.field, value: 1000000000, source: 'DRHP', confidence: 100,
      dataLineage: { docType: 'RHP', ...(opts.storedId ? { documentId: opts.storedId } : {}) },
      updatedAt: new Date('2026-12-20T00:00:00Z'),
    };
    const orchestrator = new DataConsolidationOrchestrator(
      {} as never,
      { findByIPOId: async () => [stored], trackFieldUpdate: async () => ({}), findByField: async () => null } as never,
      conflicts as never,
      null
    );
    const result = await orchestrator.consolidatedUpsertChildRows(
      'i1', opts.table,
      [{ rowKey, data: { [opts.field]: 2000000000 }, ...(opts.incomingId ? { lineage: { docType: opts.docType, documentId: opts.incomingId } } : {}) }],
      'DRHP', opts.docType
    );
    return result.rows[0].consolidatedData[opts.field];
  }

  it.each(['freshIssue', 'ofsIssue'])('a corrected re-read of the same RHP replaces ipo_details.%s', async (field) => {
    expect(await write({ table: 'ipo_details', field, docType: 'RHP', storedId: 'd1' })).toBe(2000000000);
  });

  it('a later RHP replaces a financial_statements figure when no filing date can be read', async () => {
    expect(await write({ table: 'financial_statements', field: 'revenue', docType: 'RHP', storedId: 'd1', incomingId: 'd2' })).toBe(2000000000);
  });

  it('a DRHP still never replaces an RHP figure', async () => {
    expect(await write({ table: 'ipo_details', field: 'freshIssue', docType: 'DRHP', storedId: 'd1' })).toBe(1000000000);
  });
});
