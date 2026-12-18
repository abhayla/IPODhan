/**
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
const { resetShadowCounters, resetWinnerCompareCounters, getWinnerCompareCounters, awaitPendingWinnerCompares } = await import('@ipodhan/shared/write-path');

const DOOR_KEY = 'data-persister.upsertIPO|BSE';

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

describe('upsertIPO shadow compare wiring (W6e NEW_IPO)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetShadowCounters();
    resetWinnerCompareCounters();
  });

  it('counts an insert whose caller pre-resolved no row as NEW_IPO', async () => {
    await upsertIPO(makeIpoRepository(), makeScrapedIPO(), 'BSE', null);
    await awaitPendingWinnerCompares(1000);
    expect(getWinnerCompareCounters()[DOOR_KEY].skipped).toEqual({ NEW_IPO: 1 });
  });

  it('counts a write with no pre-resolution (undefined) as NO_STORED, not NEW_IPO', async () => {
    await upsertIPO(makeIpoRepository(), makeScrapedIPO(), 'BSE');
    await awaitPendingWinnerCompares(1000);
    const skipped = getWinnerCompareCounters()[DOOR_KEY].skipped;
    expect(skipped.NEW_IPO).toBeUndefined();
    expect(skipped.NO_STORED).toBe(1);
  });
});
