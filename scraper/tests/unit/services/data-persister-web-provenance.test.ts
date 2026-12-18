/**
 * D48 (amends D36): a web/API write is judged on URL + fetch time, not quote + page. Real upsertIPO, real gate,
 * real counters; only the database edges are faked. (Header of the wiring test this was derived from:)
 * E-W7-followup: wiring of the W6e skip reason in upsertIPO. A caller that resolved identity and found NO row passes
 * `preResolvedIPO === null`; the shadow compare must then count the write as NEW_IPO (an insert), never as a missing read.
 * Runs the real upsertIPO, the real shadowGate and the real counters; only the database edges are faked.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const bulkTrackFieldUpdatesMock = vi.fn().mockResolvedValue(1);

vi.mock('@ipodhan/shared', () => ({
  db: {},
  getRedisClient: () => ({}),
}));

vi.mock('@ipodhan/shared/db/schema', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ipodhan/shared/db/schema')>()),
  ipoDemandGraph: {},
}));

vi.mock('@ipodhan/shared/utils/registrar-matcher', () => ({
  resolveRegistrarId: () => null,
}));

vi.mock('@ipodhan/shared/repositories', async (importOriginal) => {
  // T-307: keep the REAL resolveIpoRow — see data-persister-fuzzy-dedup.test.ts
  // for why a hand-copied mock of the tier logic would be wrong here.
  const actual = await importOriginal<typeof import('@ipodhan/shared/repositories')>();
  return {
    ...actual,
    // #1196: provenance is written through withDb(tx) inside the create's own transaction.
    FieldSourcesRepository: vi.fn().mockImplementation(() => ({
      bulkTrackFieldUpdates: bulkTrackFieldUpdatesMock,
      withDb: () => ({ bulkTrackFieldUpdates: bulkTrackFieldUpdatesMock }),
    })),
    DataConflictsRepository: vi.fn().mockImplementation(() => ({})),
    RegistrarRepository: vi.fn().mockImplementation(() => ({
      findAll: vi.fn().mockResolvedValue([]),
    })),
  };
});

vi.mock('../../../src/config/feature-flags.js', () => ({
  FEATURE_FLAGS: {
    ENABLE_DATA_CONSOLIDATION: true,
    ENABLE_SOURCE_TRACKING: true,
  },
  shouldUseFeature: () => false,
}));

vi.mock('../../../src/services/data-consolidation-service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/services/data-consolidation-service.js')>()),
  DataConsolidationService: vi.fn(),
}));

const { upsertIPO } = await import('../../../src/services/data-persister.js');
const { resetShadowCounters, getShadowCounters, withFetchProvenance } = await import('@ipodhan/shared/write-path');


function makeScrapedIPO() {
  return {
    companyName: 'Mopshop Distribution Ltd.',
    issueSize: 27260000,
    priceRangeMin: 138,
    priceRangeMax: 138,
    openDate: '2026-08-19',
    closeDate: '2026-08-21',
    listingExchange: 'BSE',
    segment: 'SME',
    offeringType: 'IPO',
    status: 'CLOSED',
  } as any;
}

function makeIpoRepository() {
  const created = { id: 'new-ipo-id', slug: 'mopshop-distribution-ltd' };
  return {
    findByNormalizedName: vi.fn().mockResolvedValue(null),
    findBySlug: vi.fn().mockResolvedValue(null),
    findByFuzzyName: vi.fn().mockResolvedValue(null),
    findBySymbol: vi.fn().mockResolvedValue(null),
    create: vi.fn(async (_d: unknown, o?: { inTx?: (tx: unknown, c: unknown) => Promise<void> }) => {
      await o?.inTx?.({ tag: 'create-tx' }, created);
      return created;
    }),
    update: vi.fn(),
  } as any;
}


const KEY = 'data-persister.upsertIPO|BSE';

describe('upsertIPO carries URL + fetch time for a web/API source (D48)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetShadowCounters();
  });

  it('a direct caller with no scope still gets the source URL and a fetch time, so no WEB_* refusal', async () => {
    await upsertIPO(makeIpoRepository(), makeScrapedIPO(), 'BSE', null);
    const c = getShadowCounters()[KEY];
    expect(c.byCode.WEB_URL_MISSING).toBeUndefined();
    expect(c.byCode.WEB_FETCH_TIME_MISSING).toBeUndefined();
    expect(c.byCode.STATED_QUOTE_MISSING).toBeUndefined();
    expect(c.wouldRefuse).toBe(0);
  });

  it('an orchestrator scope wins over the fallback', async () => {
    await withFetchProvenance({ sourceUrl: 'https://api.bseindia.com/BseIndiaAPI/api/x', fetchedAt: new Date() }, () =>
      upsertIPO(makeIpoRepository(), makeScrapedIPO(), 'BSE', null));
    expect(getShadowCounters()[KEY].wouldRefuse).toBe(0);
  });

  it('a scope with a blank URL is still counted as a refusal (the writer must attach one)', async () => {
    await withFetchProvenance({ sourceUrl: '', fetchedAt: new Date() }, () =>
      upsertIPO(makeIpoRepository(), makeScrapedIPO(), 'BSE', null));
    expect(getShadowCounters()[KEY].byCode.WEB_URL_MISSING).toBeGreaterThan(0);
  });
});
