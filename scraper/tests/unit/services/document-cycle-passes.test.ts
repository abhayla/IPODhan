/**
 * W-102 — runDocumentCycle two-pass restructure.
 *
 * Found live 2026-09-03 17:26: `runDocumentCycle` ran auto-persist (python
 * extraction, minutes) INSIDE the per-IPO discovery loop, so extraction time
 * was charged against `CYCLE_BUDGET.DISCOVERY_MS` (60s) — two python runs
 * took 8 minutes and the cycle stopped after ONE IPO ("budget=exhausted").
 * In production that is one IPO's filings extracted per 30-min cron at best.
 *
 * The fix: PASS 1 discovery (unchanged, under DISCOVERY_MS) never calls
 * `processPendingFilings`; PASS 2 extraction — only when the flag is on and
 * the cycle lock was acquired — iterates ALL candidates (not just the ones
 * pass 1 reached) with the ONE shared spawn budget and its own soft cap
 * (`CYCLE_BUDGET.EXTRACTION_MS`), checked BETWEEN IPOs.
 *
 * These tests fail on the pre-fix single-loop code (red), because that code
 * (a) only offers `processPendingFilings` to IPOs pass 1 actually reached
 * (bounded by the 60s discovery budget), and (b) has no extraction-side
 * budget check at all.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getTableColumns } from 'drizzle-orm';
import { ipos } from '@ipodhan/shared/db/schema';
import { DocumentRepository, DocumentFetchStateRepository } from '@ipodhan/shared';
import logger from '../../../src/utils/logger.js';

// ---------------------------------------------------------------------------
// Mocks — every dependency runDocumentCycle touches, fake-deps style (see
// filing-auto-persist.test.ts / s02-step-ledger-wiring.test.ts for the same
// pattern in this repo).
// ---------------------------------------------------------------------------

const dbExecuteMock = vi.fn();
const storedFileStateMock = vi.fn((..._a: unknown[]) => ({ kind: 'present' }));
const dbInsertMock = vi.fn().mockReturnValue({ values: vi.fn().mockResolvedValue(undefined) });
// Item 5 slice s4: hoisted so tests can assert the field-plan pass called
// (or did not call) the repository, independent of the vi.mock factory.
const upsertGeneratedRowsMock = vi.fn().mockResolvedValue({ inserted: 0, updated: 0 });

// CRITICAL-1 fix (S4 review round 2): document-cycle.ts now builds a FieldSourceOverridesRepository
// once per cycle for the field-plan generate/walk paths -- it calls db.select()...where()...orderBy()
// (listActiveFor/listActive). None of these unit tests exercise overrides, so the mock resolves to
// an empty result set (matching the resolver's own "no active override" contract), never a DB call.
const dbSelectChain = {
  from: vi.fn().mockReturnThis(),
  where: vi.fn().mockReturnThis(),
  orderBy: vi.fn().mockResolvedValue([]),
};
const dbSelectMock = vi.fn(() => dbSelectChain);

vi.mock('@ipodhan/shared', () => ({
  db: {
    execute: (...args: unknown[]) => dbExecuteMock(...args),
    insert: (...args: unknown[]) => dbInsertMock(...args),
    select: (...args: unknown[]) => dbSelectMock(...args),
    // PASS 2.5 plants under the ipos FOR SHARE lock (Tier A MAJOR-1): the tx re-reads the IPO's
    // type slice; this stub answers with the id the query binds and a MAINBOARD type.
    transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        execute: async (q: { queryChunks?: unknown[] }) => ({
          rows: [{ id: (q.queryChunks ?? []).find((c) => typeof c === 'string'), segment: 'MAINBOARD', listing_exchanges: null }],
        }),
      }),
  },
  getRedisClient: () => ({}),
  DocumentRepository: vi.fn().mockImplementation(() => ({
    findByIPO: vi.fn().mockResolvedValue([]),
  })),
  DocumentFetchStateRepository: vi.fn().mockImplementation(() => ({
    listForIpo: vi.fn().mockResolvedValue([]),
    update: vi.fn().mockResolvedValue(undefined),
  })),
  IPORepository: vi.fn().mockImplementation(() => ({})),
  IpoPipelineStepsRepository: vi.fn().mockImplementation(() => ({
    findByIpo: vi.fn().mockResolvedValue([]),
  })),
  IpoFieldPlanRepository: vi.fn().mockImplementation(() => ({
    upsertGeneratedRows: (...args: unknown[]) => upsertGeneratedRowsMock(...args),
  })),
}));

vi.mock('../../../src/services/data-persister.js', () => ({
  recordBseDiscoveryMetadata: vi.fn().mockResolvedValue(undefined),
  recordDocumentSourceHints: vi.fn().mockResolvedValue(undefined),
}));

const runIpoMock = vi.fn().mockImplementation((ipo: { id: string }) => ({
  ipoId: ipo.id,
  companyName: 'Test Co',
  stage: 'PRE_OPEN',
  skipped: false,
  skipReason: '',
  due: [],
  found: [],
  notYetFiled: [],
  notFound: [],
  blocked: [],
  notApplicable: [],
  superseded: [],
  leadManagers: [],
  attempts: [],
  networkCalls: 0,
}));

vi.mock('../../../src/services/document-discovery-runner.js', () => ({
  DocumentDiscoveryRunner: vi.fn().mockImplementation(() => ({
    runIpo: (...args: unknown[]) => runIpoMock(...args),
  })),
  defaultFetcher: {},
  toStateRow: (r: unknown) => r,
}));

vi.mock('../../../src/utils/network-counter.js', () => ({
  NetworkCounter: vi.fn().mockImplementation(() => ({ byHost: () => ({}) })),
}));

vi.mock('../../../src/services/company-host-source.js', () => ({
  isVerifierUrl: () => false,
  // OD-37 slice 22-7: the cycle now loads the registrar host allow-list once
  // per run. A partial mock that omits these throws at the call site, which is
  // how 28 tests in this file failed on the first version of that slice.
  resetRegistrarDocumentHostsCache: () => {},
  loadRegistrarDocumentHosts: async () => new Set<string>(),
}));

// W-124 round 2: a vi.fn() (not a plain arrow) so individual tests can
// override the stage per DB status — the round-1 tests below all want the
// default fixed 'PRE_OPEN' regardless of status, the round-2 LISTED tests
// need the real status-to-stage mapping to reach the LISTED-only code paths.
const deriveLifecycleStageMock = vi.fn(() => 'PRE_OPEN' as string);
vi.mock('../../../src/scheduler/stage-reconciler.js', () => ({
  deriveLifecycleStage: (...args: unknown[]) => deriveLifecycleStageMock(...args),
}));

vi.mock('../../../src/services/document-store.js', async () => {
  // PR #1472 r1: the re-read order ranks by the purge's REAL projected date (no stub).
  const actual = await vi.importActual<typeof import('../../../src/services/document-store.js')>('../../../src/services/document-store.js');
  return {
  projectPurgeDueAt: actual.projectPurgeDueAt,
  decideIpoPurge: vi.fn(),
  storedFileState: (...args: unknown[]) => storedFileStateMock(...args),
  hasStoredFile: () => true,
  getStoreDir: () => '.',
  decidePurge: vi.fn(),
  purgeIpoDocuments: vi.fn(),
  getRetentionDays: () => 7,
  getMaxRetentionDays: () => 30,
  };
});

const FEATURE_FLAGS: {
  ENABLE_FILING_AUTO_PERSIST: boolean;
  ENABLE_UPCOMING_DISCOVERY_RESERVATION: boolean;
  ENABLE_FIELD_PLAN: boolean;
} = {
  ENABLE_FILING_AUTO_PERSIST: true,
  ENABLE_UPCOMING_DISCOVERY_RESERVATION: false,
  // Item 5 slice s4: default off, matching the real flag's default in every slot.
  ENABLE_FIELD_PLAN: false,
};
vi.mock('../../../src/config/feature-flags.js', () => ({ FEATURE_FLAGS }));

vi.mock('../../../src/services/step-ledger.js', () => ({
  initStepLedger: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../src/services/step-ledger-recorders.js', () => ({
  recordDocumentRunSteps: vi.fn().mockResolvedValue(undefined),
}));

// F2: decrement the SHARED spawnBudget when the mock is given one (mirrors
// what the real processPendingFilings does), so a test can observe whether
// the second candidate sees the FIRST candidate's spend or a fresh budget.
const processPendingFilingsMock = vi.fn(
  async (ipo: { id: string }, deps: { spawnBudget?: { remaining: number } } | undefined) => {
    if (deps?.spawnBudget) deps.spawnBudget.remaining -= 1;
    return {
      ipoId: ipo.id,
      considered: 0,
      extracted: 0,
      persisted: 0,
      failed: 0,
      skipped: [],
      spawned: 0,
      skippedBudget: 0,
      anchorsConsidered: 0,
      anchorsSpawned: 0,
      anchorsPersisted: 0,
      anchorsManualReview: 0,
      anchorsFailed: 0,
    };
  }
);
const buildAutoPersistDepsMock = vi.fn().mockImplementation(() => ({}));

vi.mock('../../../src/services/filing-auto-persist.js', () => ({
  // Item 45: the re-read selection reads these three (document-cycle.ts selectRereadCandidates).
  EXTRACTABLE_DOC_TYPES: ['PRICE_BAND_AD', 'RHP', 'DRHP', 'PROSPECTUS'],
  rereadSinceFor: () => 'extract_filing.py@2026-10-03',
  versionAtLeast: (recorded: string | null, floor: string) => recorded === floor,
  processPendingFilings: (...args: unknown[]) => processPendingFilingsMock(...args),
  buildAutoPersistDeps: (...args: unknown[]) => buildAutoPersistDepsMock(...args),
  DEFAULT_MAX_SPAWNS_PER_CYCLE: 3,
  // W-168: the anchor allocation report's own per-cycle spawn budget.
  anchorMaxSpawnsPerCycle: () => 1,
  FILING_EXTRACTION_LOCK_TTL_MS: 45 * 60 * 1000,
}));

const lockAcquireMock = vi.fn().mockResolvedValue({ acquired: true, token: 'tok-1' });
const lockReleaseMock = vi.fn().mockResolvedValue(undefined);
vi.mock('../../../src/utils/distributed-lock.js', () => ({
  DistributedLock: vi.fn().mockImplementation(() => ({
    acquire: (...args: unknown[]) => lockAcquireMock(...args),
    release: (...args: unknown[]) => lockReleaseMock(...args),
  })),
}));

// loadCandidateIpos hits the DB directly via `db.execute(sql...)`; stub the
// raw rows it expects rather than mocking loadCandidateIpos itself, so the
// real candidate-shaping logic (including the live-window filter) still runs.
function candidateRow(id: string, status = 'OPEN') {
  return {
    id,
    company_name: `Company ${id}`,
    slug: id,
    symbol: null,
    segment: 'MAINBOARD',
    status,
    price_range_min: null,
    price_range_max: null,
    listing_date: null,
    bse_ipo_no: null,
    company_website: null,
    verifier_url: null,
  };
}

/**
 * W-136: a LISTED row `candidateRow` cannot produce — `isInLiveWindow` drops
 * a LISTED status with a null `listing_date` before it ever reaches
 * `deriveLifecycleStage`, so the W-136 reservation tests need a real recent
 * listing date to stay inside the live window.
 */
function listedCandidateRow(id: string) {
  return { ...candidateRow(id, 'LISTED'), listing_date: new Date().toISOString().slice(0, 10) };
}

const { runDocumentCycle, PURGE_CANDIDATES_SQL } = await import('../../../src/services/document-cycle.js');

beforeEach(() => {
  vi.clearAllMocks();
  // PIN THE CLOCK TO A WEEKDAY. `runDocumentCycle` consults the IST calendar
  // gate (document-cycle-calendar-gate.ts), which on a Saturday or Sunday
  // returns `eligible: 0` and skips every candidate — so on a weekend these
  // tests asserted the day of the week instead of the behaviour they name,
  // and the whole file went red with "expected [] to have a length of 2".
  // Measured 2026-09-19 (a Saturday): 10 failures across this file and
  // document-cycle-listed-rotation.test.ts, on main, with no code change.
  // Wednesday 2026-09-16 09:00 IST = 03:30Z — a plain trading day, and inside
  // market hours so no live-window branch changes either.
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-16T03:30:00.000Z'));
  FEATURE_FLAGS.ENABLE_FILING_AUTO_PERSIST = true;
  deriveLifecycleStageMock.mockImplementation(() => 'PRE_OPEN');
  lockAcquireMock.mockResolvedValue({ acquired: true, token: 'tok-1' });
  // Restore the default implementation every test — `clearAllMocks()` clears
  // call history but NOT a `mockImplementation` a previous test installed
  // (e.g. the F2 spawn-budget-observation test below), so tests must not rely
  // on implementation ordering.
  processPendingFilingsMock.mockImplementation(
    async (ipo: { id: string }, deps: { spawnBudget?: { remaining: number } } | undefined) => {
      if (deps?.spawnBudget) deps.spawnBudget.remaining -= 1;
      return {
        ipoId: ipo.id,
        considered: 0,
        extracted: 0,
        persisted: 0,
        failed: 0,
        skipped: [],
        spawned: 0,
        skippedBudget: 0,
        anchorsConsidered: 0,
        anchorsSpawned: 0,
        anchorsPersisted: 0,
        anchorsManualReview: 0,
        anchorsFailed: 0,
      };
    }
  );
  runIpoMock.mockImplementation((ipo: { id: string }) => ({
    ipoId: ipo.id,
    companyName: 'Test Co',
    stage: 'PRE_OPEN',
    skipped: false,
    skipReason: '',
    due: [],
    found: [],
    notYetFiled: [],
    notFound: [],
    blocked: [],
    notApplicable: [],
    superseded: [],
    leadManagers: [],
    attempts: [],
    networkCalls: 0,
  }));
  dbExecuteMock.mockResolvedValue({ rows: [candidateRow('ipo-1'), candidateRow('ipo-2')] });
});

describe('W-102 — pass 2 offers EVERY candidate to processPendingFilings, not only what pass 1 reached', () => {
  it('with the flag on and a discovery budget of 0 (pass 1 processes nothing), pass 2 still calls processPendingFilings for BOTH candidates', async () => {
    await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });

    // #1247 item 1: the default mock spends the shared budget on ANY call
    // regardless of phase, so the reservation pre-pass (phase 'rereads',
    // capped to 1 slot) spends its slot on ipo-1 and stops before ipo-2 —
    // one extra leading call to ipo-1 ahead of the fresh pass over both.
    expect(processPendingFilingsMock).toHaveBeenCalledTimes(3);
    const idsOffered = processPendingFilingsMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(idsOffered).toEqual(['ipo-1', 'ipo-1', 'ipo-2']);
  });

  it('flag off — processPendingFilings is never called (regression guard)', async () => {
    FEATURE_FLAGS.ENABLE_FILING_AUTO_PERSIST = false;
    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(processPendingFilingsMock).not.toHaveBeenCalled();
    expect(lockAcquireMock).not.toHaveBeenCalled();
  });
});

describe('W-102 — the spawn budget object is the SAME instance across both candidates', () => {
  it('reuses one AutoPersistDeps (and its spawnBudget) for every candidate in pass 2', async () => {
    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(buildAutoPersistDepsMock).toHaveBeenCalledTimes(1);
    // #1247 item 1: one extra leading call (the reservation pre-pass) — see
    // the test above for why.
    expect(processPendingFilingsMock).toHaveBeenCalledTimes(3);
    const deps1 = processPendingFilingsMock.mock.calls[0][1];
    const deps2 = processPendingFilingsMock.mock.calls[1][1];
    expect(deps1).toBe(deps2);
  });

  // F2 (S-02 round 6): identity alone doesn't prove the budget is SPENT
  // across candidates — a fresh `{remaining: N}` object could be assigned to
  // the same `deps.spawnBudget` property every iteration and `deps1 === deps2`
  // would still hold. Assert the actual counter value the second candidate
  // observes is the FIRST candidate's spend, not a reset one.
  it('the second candidate observes the budget the FIRST candidate already spent (3 then 2), not a fresh one', async () => {
    const observedRemaining: number[] = [];
    processPendingFilingsMock.mockImplementation(
      async (ipo: { id: string }, deps: { spawnBudget?: { remaining: number } } | undefined) => {
        observedRemaining.push(deps?.spawnBudget?.remaining as number);
        if (deps?.spawnBudget) deps.spawnBudget.remaining -= 1;
        return {
          ipoId: ipo.id,
          considered: 0,
          extracted: 0,
          persisted: 0,
          failed: 0,
          skipped: [],
          spawned: 1,
          skippedBudget: 0,
          anchorsConsidered: 0,
          anchorsSpawned: 0,
          anchorsPersisted: 0,
          anchorsManualReview: 0,
          anchorsFailed: 0,
        };
      }
    );

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    // DEFAULT_MAX_SPAWNS_PER_CYCLE is mocked to 3 (line above) — the SAME
    // value real production uses today. #1247 item 1: the reservation
    // pre-pass (capped to 1) runs first — this mock spends on ANY call
    // regardless of phase, so it sees remaining=1, spends it, and the loop
    // stops before ipo-2; the fresh pass then sees the restored 2, then 1.
    expect(observedRemaining).toEqual([1, 2, 1]);
  });
});

describe('F1 — the cycle lock NOT being acquired skips extraction but never discovery', () => {
  it('lock unavailable: processPendingFilings and lock.release are never called; discovery still runs for every candidate', async () => {
    lockAcquireMock.mockResolvedValue({ acquired: false });

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(processPendingFilingsMock).not.toHaveBeenCalled();
    expect(lockReleaseMock).not.toHaveBeenCalled();
    // Discovery (pass 1) is independent of the extraction lock — both
    // candidates still get a discovery pass.
    expect(runIpoMock).toHaveBeenCalledTimes(2);
  });
});

describe('W-102 — pass 2 stops BETWEEN IPOs once EXTRACTION_MS is exceeded', () => {
  it('processes the first candidate, then stops before the second once the clock says the extraction budget is spent', async () => {
    // Call sequence inside runDocumentCycle once `now` is threaded through:
    //   1: startedAt
    //   2: discovery-loop check (candidate 1)
    //   3: discovery-loop check (candidate 2)
    //   4: extractionStartedAt
    //   5: extraction-loop check (candidate 1) -> 0ms elapsed, proceed
    //   6: extraction-loop check (candidate 2) -> budget exceeded, stop
    //   7+: duration calc for the summary (repeats last value)
    const values = [0, 0, 0, 1_000, 1_000, 1_100, 1_100];
    let i = 0;
    const now = vi.fn(() => (i < values.length ? values[i++] : values[values.length - 1]));

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 50, now });

    expect(processPendingFilingsMock).toHaveBeenCalledTimes(1);
    expect((processPendingFilingsMock.mock.calls[0][0] as { id: string }).id).toBe('ipo-1');
  });
});

/**
 * W-101 — runDocumentPurge's SQL used `upper(i.status)`, but `ipos.status` is
 * the `ipo_status` ENUM, not text: Postgres 42883 ("function upper(ipo_status)
 * does not exist") failed the purge on EVERY run. Fix: `upper(i.status::text)`.
 * Same pattern as `stage-reconciler-job.test.ts` (W-100) — every `i.<column>`
 * reference must be a real `ipos` column, checked without a live database.
 */
describe('F4 — extraction_blocked/extraction_failed tally covers pass 2, over every candidate', () => {
  it('a document that PASS 2 pushed into MANUAL_REVIEW is counted in THIS cycle summary', async () => {
    // ipo-2 is only reached because the tally now runs AFTER pass 2, over
    // every candidate — not from the snapshot pass 1 took before pass 2 had
    // written anything.
    vi.mocked(DocumentRepository).mockImplementationOnce(
      () =>
        ({
          findByIPO: vi.fn((ipoId: string) =>
            Promise.resolve(ipoId === 'ipo-2' ? [{ extractionStatus: 'MANUAL_REVIEW' }] : [])
          ),
        }) as never
    );

    const summary = await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(summary.extractionBlocked).toBe(1);
  });
});

describe('W-124 — one purge (WITHDRAWN/POSTPONED) slot is reserved regardless of the discovery budget', () => {
  beforeEach(() => {
    // #1316: this file's global default stage mock always returns 'PRE_OPEN'
    // regardless of the row's real status, which (post-#1316) makes every
    // OPEN candidateRow here look like a zero-row rank-2 first-touch
    // candidate too. These tests are about the PURGE reservation only, so
    // map status straight through (matching the #468 block's own pattern
    // below) so 'OPEN' rows stay rank 0, not rank 2.
    deriveLifecycleStageMock.mockImplementation((args: unknown) => (args as { status: string }).status);
  });

  it('with budgetMs=0 (the live backlog would normally get zero slots), the WITHDRAWN candidate is still processed', async () => {
    dbExecuteMock.mockResolvedValue({
      rows: [candidateRow('ipo-1', 'OPEN'), candidateRow('ipo-2', 'OPEN'), candidateRow('withdrawn-1', 'WITHDRAWN')],
    });

    await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });

    const idsProcessed = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(idsProcessed).toContain('withdrawn-1');
    expect(idsProcessed).toHaveLength(1);
  });

  it('with no purge candidate present, budgetMs=0 processes nobody (no reservation to make)', async () => {
    dbExecuteMock.mockResolvedValue({
      rows: [candidateRow('ipo-1', 'OPEN'), candidateRow('ipo-2', 'OPEN')],
    });

    await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });

    expect(runIpoMock).not.toHaveBeenCalled();
  });

  it('a purge candidate reached BEFORE the budget trips is processed normally, with no double-processing', async () => {
    dbExecuteMock.mockResolvedValue({
      rows: [candidateRow('withdrawn-1', 'WITHDRAWN'), candidateRow('ipo-1', 'OPEN')],
    });

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    const idsProcessed = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(idsProcessed.filter((id) => id === 'withdrawn-1')).toHaveLength(1);
    expect(idsProcessed).toContain('ipo-1');
  });
});

describe('W-136 — up to listedCap LISTED slots are reserved when the budget trips, mirroring the purge reservation', () => {
  beforeEach(() => {
    // Map each candidate row's own status straight to its stage (identity),
    // so LISTED/WITHDRAWN/OPEN rows fed by `candidateRow(id, status)` reach
    // the real rank-3/4 branches instead of the file's default fixed
    // 'PRE_OPEN' stage.
    deriveLifecycleStageMock.mockImplementation((args: unknown) => (args as { status: string }).status);
  });

  afterEach(() => {
    delete process.env.DOCUMENT_CYCLE_LISTED_CAP;
  });

  it('(a) budget trips before LISTED is reached, cap=2, 3 incomplete LISTED candidates -> exactly 2 are processed after the trip', async () => {
    process.env.DOCUMENT_CYCLE_LISTED_CAP = '2';
    dbExecuteMock.mockResolvedValue({
      rows: [listedCandidateRow('listed-1'), listedCandidateRow('listed-2'), listedCandidateRow('listed-3')],
    });

    const summary = await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });

    const idsProcessed = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(idsProcessed).toHaveLength(2);
    expect(idsProcessed).toEqual(['listed-1', 'listed-2']); // walk order
    expect(summary.listedProcessedAfterBudget).toBe(2);
    expect(summary.listedReserved).toBe(2);
  });

  it('(b) budget trips with a purge candidate AND LISTED candidates present -> both reservations fire, nothing runs twice', async () => {
    process.env.DOCUMENT_CYCLE_LISTED_CAP = '2';
    dbExecuteMock.mockResolvedValue({
      rows: [
        candidateRow('withdrawn-1', 'WITHDRAWN'),
        listedCandidateRow('listed-1'),
        listedCandidateRow('listed-2'),
      ],
    });

    const summary = await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });

    const idsProcessed = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(idsProcessed).toHaveLength(3);
    expect(new Set(idsProcessed).size).toBe(3); // no duplicate processing
    expect(idsProcessed).toContain('withdrawn-1');
    expect(idsProcessed).toContain('listed-1');
    expect(idsProcessed).toContain('listed-2');
    expect(summary.listedProcessedAfterBudget).toBe(2);
  });

  it('(c) budget does not trip -> listedReserved and listedProcessedAfterBudget stay 0, behavior unchanged', async () => {
    process.env.DOCUMENT_CYCLE_LISTED_CAP = '2';
    dbExecuteMock.mockResolvedValue({
      rows: [listedCandidateRow('listed-1'), listedCandidateRow('listed-2')],
    });

    const summary = await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(summary.budgetExhausted).toBe(false);
    expect(summary.listedReserved).toBe(0);
    expect(summary.listedProcessedAfterBudget).toBe(0);
    const idsProcessed = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(idsProcessed).toEqual(['listed-1', 'listed-2']);
  });

  it('(d) a LISTED candidate already processed before the trip is not processed again by the reservation', async () => {
    process.env.DOCUMENT_CYCLE_LISTED_CAP = '2';
    dbExecuteMock.mockResolvedValue({
      rows: [listedCandidateRow('listed-1'), listedCandidateRow('listed-2')],
    });

    // Sequence: startedAt=0; loop check for listed-1 (0-0=0 < 500, processed
    // normally); loop check for listed-2 (1000-0=1000 >= 500, budget trips —
    // the reservation must pick up ONLY listed-2, not re-run listed-1).
    const values = [0, 0, 1_000];
    let i = 0;
    const now = vi.fn(() => (i < values.length ? values[i++] : values[values.length - 1]));

    const summary = await runDocumentCycle({ budgetMs: 500, extractionBudgetMs: 999_999, now });

    const idsProcessed = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(idsProcessed.filter((id) => id === 'listed-1')).toHaveLength(1);
    expect(idsProcessed.filter((id) => id === 'listed-2')).toHaveLength(1);
    expect(summary.listedProcessedAfterBudget).toBe(1);
    expect(summary.listedReserved).toBe(1);
  });
});

/**
 * W-124 round 2 (Tier A review findings) — MAJOR-1 and MAJOR-2.
 *
 * MAJOR-1: a complete LISTED row (`alreadyComplete === true`) must not enter
 * `candidates` at all, so it costs zero DB round trips in PASS 1
 * (`runIpo`/`processCandidate`), PASS 2 (`processPendingFilings`), or the F4
 * extraction tally (`documents.findByIPO`) — only counted in the summary.
 *
 * MAJOR-2: `enrichListedCandidates` is bounded to `listedCap * 4` LISTED
 * rows — the sequential N+1 (`store.listForIpo` per LISTED row) must never
 * scan the whole LISTED backlog before the discovery budget clock starts.
 */
/** N days ago as a `YYYY-MM-DD` string — must stay inside the 10-day live window (`isInLiveWindow`). */
function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * #468 — a rank-2 UPCOMING/PRE_OPEN slot is reserved when the budget trips,
 * mirroring the W-124 purge reservation and the W-136 LISTED reservation.
 *
 * RCA: `runDocumentCycle` reserves a guaranteed slot for the rank-4 purge
 * candidate (W-124) and up to `listedCap` rank-3 LISTED candidates (W-136)
 * when `CYCLE_BUDGET.DISCOVERY_MS` trips mid-walk, but reserves nothing for
 * rank-2 UPCOMING/PRE_OPEN — so a full OPEN+CLOSED backlog that alone
 * consumes the budget starves every UPCOMING row indefinitely (observed:
 * Manika Plastech, ~48-96 production cycles with zero
 * `document_fetch_state` rows).
 *
 * These tests fail on the pre-fix code (red) with the flag on: budgetMs=0
 * means the live backlog (OPEN candidates) gets zero slots, and with no
 * rank-2 reservation, runIpo is never called for the UPCOMING candidate.
 */
describe('#468 — one UPCOMING/PRE_OPEN slot is reserved when the budget trips, mirroring the purge/LISTED reservations', () => {
  beforeEach(() => {
    FEATURE_FLAGS.ENABLE_UPCOMING_DISCOVERY_RESERVATION = true;
    // Map each candidate row's own status straight to its stage (identity),
    // so OPEN/UPCOMING rows fed by `candidateRow(id, status)` reach the real
    // rank-0/rank-2 branches instead of the file's default fixed 'PRE_OPEN'
    // stage (see the W-136 block above for the same pattern).
    deriveLifecycleStageMock.mockImplementation((args: unknown) => (args as { status: string }).status);
  });

  it('with budgetMs=0 (the OPEN backlog alone exhausts the budget), the UPCOMING candidate is still processed (ensureRow reached)', async () => {
    dbExecuteMock.mockResolvedValue({
      rows: [candidateRow('open-1', 'OPEN'), candidateRow('open-2', 'OPEN'), candidateRow('upcoming-1', 'UPCOMING')],
    });

    const summary = await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });

    // #1316: upcoming-1 has zero document_fetch_state rows, so the
    // UNCONDITIONAL first-touch pass reaches it before the ranked walk even
    // starts — the old 1-slot post-budget-trip reservation no longer needs
    // to fire for it (upcomingReserved/upcomingProcessedAfterBudget stay 0).
    const idsProcessed = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(idsProcessed).toContain('upcoming-1');
    expect(summary.firstTouchProcessed).toBe(1);
    expect(summary.upcomingReserved).toBe(0);
    expect(summary.upcomingProcessedAfterBudget).toBe(0);
  });

  it('with no UPCOMING candidate present, the reservation makes no extra call (no regression to the purge/LISTED reservations)', async () => {
    dbExecuteMock.mockResolvedValue({
      rows: [candidateRow('open-1', 'OPEN'), candidateRow('open-2', 'OPEN')],
    });

    const summary = await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });

    expect(runIpoMock).not.toHaveBeenCalled();
    expect(summary.upcomingReserved).toBe(0);
    expect(summary.upcomingProcessedAfterBudget).toBe(0);
  });

  it('an UPCOMING candidate reached BEFORE the budget trips is processed normally, with no double-processing', async () => {
    dbExecuteMock.mockResolvedValue({
      rows: [candidateRow('upcoming-1', 'UPCOMING'), candidateRow('open-1', 'OPEN')],
    });

    // rank order puts open-1 (rank 0) before upcoming-1 (rank 2) in the real
    // walk, so drive budgetMs high enough that both are reached in the
    // normal walk before any trip.
    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    const idsProcessed = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(idsProcessed.filter((id) => id === 'upcoming-1')).toHaveLength(1);
    expect(idsProcessed).toContain('open-1');
  });

  it('budget does not trip -> upcomingReserved/upcomingProcessedAfterBudget stay 0, behavior unchanged', async () => {
    dbExecuteMock.mockResolvedValue({
      rows: [candidateRow('upcoming-1', 'UPCOMING')],
    });

    const summary = await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(summary.budgetExhausted).toBe(false);
    expect(summary.upcomingReserved).toBe(0);
    expect(summary.upcomingProcessedAfterBudget).toBe(0);
  });

  it('flag OFF — the OLD 1-slot reservation does not fire, but #1316\'s first-touch pass still gives the zero-row UPCOMING candidate its first visit (correctness, not a tunable reservation)', async () => {
    FEATURE_FLAGS.ENABLE_UPCOMING_DISCOVERY_RESERVATION = false;
    dbExecuteMock.mockResolvedValue({
      rows: [candidateRow('open-1', 'OPEN'), candidateRow('upcoming-1', 'UPCOMING')],
    });

    const summary = await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });

    const idsProcessed = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(idsProcessed).toContain('upcoming-1');
    expect(summary.firstTouchProcessed).toBe(1);
    expect(summary.upcomingReserved).toBe(0);
  });

  /**
   * MAJOR-1 (#468 round 2, Tier A review) established the ROTATION key for
   * the old 1-slot reservation, for the case where a row has genuinely
   * already been visited (has a real `last_attempt_at`) and is merely
   * waiting its turn again behind a busy rival. #1316 changes the ZERO-ROW
   * case this test used to exercise: both `upcoming-far` and `upcoming-soon`
   * start with NO document_fetch_state rows at all, so #1316's first-touch
   * pass gives BOTH their first visit in cycle 1 — there is no rotation to
   * prove for a row that has never been attempted even once, because
   * neither one is starved past cycle 1 any more.
   */
  it('#1316: two UPCOMING candidates with ZERO document_fetch_state rows both get their first visit in cycle 1 (no rotation needed — neither is starved)', async () => {
    vi.mocked(DocumentFetchStateRepository).mockImplementation(
      () =>
        ({
          listForIpo: vi.fn(() => []),
          update: vi.fn().mockResolvedValue(undefined),
        }) as never
    );
    const rows = [
      candidateRow('open-1', 'OPEN'),
      { ...candidateRow('upcoming-far', 'UPCOMING'), open_date: daysAgo(-30) },
      { ...candidateRow('upcoming-soon', 'UPCOMING'), open_date: daysAgo(-2) },
    ];
    dbExecuteMock.mockResolvedValue({ rows });

    const summary = await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });
    const ids = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(ids).toContain('upcoming-soon');
    expect(ids).toContain('upcoming-far');
    expect(summary.firstTouchProcessed).toBe(2);
    // The old 1-slot reservation never needs to fire — first-touch already
    // covered both zero-row rows.
    expect(summary.upcomingReserved).toBe(0);
  });

  /**
   * MAJOR-1's rotation key still matters for a row that HAS a real
   * `last_attempt_at` (genuinely touched, not first-touch's target) and is
   * merely waiting its turn behind a busy rival — the old 1-slot reservation
   * path, unchanged by #1316.
   */
  it('an already-touched UPCOMING candidate rotates behind its rival across cycles (MAJOR-1, unchanged by #1316)', async () => {
    const touched = new Map<string, Date>([
      ['upcoming-far', new Date('2026-08-01')],
      ['upcoming-soon', new Date('2026-08-01')],
    ]);
    vi.mocked(DocumentFetchStateRepository).mockImplementation(
      () =>
        ({
          listForIpo: vi.fn((ipoId: string) => {
            const at = touched.get(ipoId);
            return at ? [{ id: `${ipoId}-r1`, docType: 'DRHP', state: 'WANTED', lastAttemptAt: at }] : [];
          }),
          update: vi.fn().mockResolvedValue(undefined),
        }) as never
    );
    const rows = [
      candidateRow('open-1', 'OPEN'),
      { ...candidateRow('upcoming-far', 'UPCOMING'), open_date: daysAgo(-30) },
      { ...candidateRow('upcoming-soon', 'UPCOMING'), open_date: daysAgo(-2) },
    ];
    dbExecuteMock.mockResolvedValue({ rows });

    // Cycle 1: both already touched at the SAME timestamp -> tie, open_date
    // tie-break picks the soonest-opening one for the single reserved slot.
    const summary1 = await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });
    const ids1 = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(ids1).toContain('upcoming-soon');
    expect(ids1).not.toContain('upcoming-far');
    expect(summary1.upcomingReserved).toBe(1);
    expect(summary1.firstTouchProcessed).toBe(0);

    // Simulate what cycle 1 actually did: `upcoming-soon` rotates to now.
    touched.set('upcoming-soon', new Date('2026-09-01'));
    runIpoMock.mockClear();

    // Cycle 2: `upcoming-far` (touched further in the past) now sorts ahead
    // of `upcoming-soon` in the rank-2 rotation, so it wins the slot.
    const summary2 = await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });
    const ids2 = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(ids2).toContain('upcoming-far');
    expect(ids2).not.toContain('upcoming-soon');
    expect(summary2.upcomingReserved).toBe(1);
  });

  /**
   * #1316 core class proof (supersedes the old MAJOR-1 "across 4 cycles"
   * shape for the ZERO-ROW case): N=4 starved UPCOMING rows, all with ZERO
   * document_fetch_state rows, behind an OPEN+CLOSED backlog that exhausts
   * the discovery budget every cycle (budgetMs: 0). Before #1316, the old
   * 1-slot reservation needed N cycles to reach all N rows (RED on
   * origin/main: exactly 1 of 4 in cycle 1). #1316's first-touch pass reaches
   * ALL N in cycle 1 (GREEN), bounded by the count of zero-row rows, not a
   * fixed slot.
   */
  it('N=4 zero-row UPCOMING rows behind a full OPEN+CLOSED backlog -> all 4 reached in ONE cycle (red on origin/main: 1 of 4)', async () => {
    const touched = new Map<string, Date>();
    vi.mocked(DocumentFetchStateRepository).mockImplementation(
      () =>
        ({
          listForIpo: vi.fn((ipoId: string) => {
            const at = touched.get(ipoId);
            return at ? [{ id: `${ipoId}-r1`, docType: 'DRHP', state: 'WANTED', lastAttemptAt: at }] : [];
          }),
          update: vi.fn().mockResolvedValue(undefined),
        }) as never
    );

    const N = 4;
    const upcomingIds = Array.from({ length: N }, (_, i) => `upcoming-${i}`);
    const rows = [
      candidateRow('open-1', 'OPEN'),
      candidateRow('closed-1', 'CLOSED'),
      // Soonest-opening first (walk order), same as the Manika Plastech
      // production shape — the pre-fix code always picked index 0.
      ...upcomingIds.map((id, i) => ({ ...candidateRow(id, 'UPCOMING'), open_date: daysAgo(-(i + 1)) })),
    ];
    dbExecuteMock.mockResolvedValue({ rows });

    const summary = await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });
    const upcomingReached = runIpoMock.mock.calls
      .map((c) => (c[0] as { id: string }).id)
      .filter((id) => id.startsWith('upcoming-'));
    expect(new Set(upcomingReached)).toEqual(new Set(upcomingIds));
    expect(summary.firstTouchProcessed).toBe(N);
    expect(summary.upcomingReserved).toBe(0); // first-touch already covered every zero-row row
  });

  /**
   * Historical shape kept as a regression guard for the OLD per-cycle
   * rotation, now exercised only on rows that ARE already touched (so
   * first-touch does not intercept them) — MAJOR-1's guarantee still holds
   * for that case.
   */
  it('N=4 ALREADY-TOUCHED UPCOMING rows behind a full backlog -> across 4 cycles every one is reached, none twice (MAJOR-1, unchanged)', async () => {
    // Every row starts with a real (if old) attempt, so none is a
    // first-touch target — this isolates the old rotation behavior.
    const touched = new Map<string, Date>(
      Array.from({ length: 4 }, (_, i) => [`upcoming-${i}`, new Date(2026, 0, 1 + i)] as const)
    );
    vi.mocked(DocumentFetchStateRepository).mockImplementation(
      () =>
        ({
          listForIpo: vi.fn((ipoId: string) => {
            const at = touched.get(ipoId);
            return at ? [{ id: `${ipoId}-r1`, docType: 'DRHP', state: 'WANTED', lastAttemptAt: at }] : [];
          }),
          update: vi.fn().mockResolvedValue(undefined),
        }) as never
    );

    const N = 4;
    const upcomingIds = Array.from({ length: N }, (_, i) => `upcoming-${i}`);
    const rows = [
      candidateRow('open-1', 'OPEN'),
      candidateRow('closed-1', 'CLOSED'),
      ...upcomingIds.map((id, i) => ({ ...candidateRow(id, 'UPCOMING'), open_date: daysAgo(-(i + 1)) })),
    ];
    dbExecuteMock.mockResolvedValue({ rows });

    const reachedPerCycle: string[] = [];
    for (let cycle = 0; cycle < N; cycle++) {
      runIpoMock.mockClear();
      const summary = await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });
      const upcomingReached = runIpoMock.mock.calls
        .map((c) => (c[0] as { id: string }).id)
        .filter((id) => id.startsWith('upcoming-'));
      expect(upcomingReached).toHaveLength(1); // exactly one rank-2 row per cycle (UPCOMING_RESERVE_SLOTS)
      expect(summary.upcomingReserved).toBe(1);
      expect(summary.firstTouchProcessed).toBe(0);
      reachedPerCycle.push(upcomingReached[0]);
      touched.set(upcomingReached[0], new Date(2026, 8, 1 + cycle));
    }

    // The class proof: every one of the N rows was reached across N cycles —
    // not the same row N times.
    expect(new Set(reachedPerCycle).size).toBe(N);
    expect(new Set(reachedPerCycle)).toEqual(new Set(upcomingIds));
  });

  /**
   * MAJOR-1: mirrors the LISTED alreadyComplete drop (W-124 round 2) for
   * rank 2 — a row with nothing left to do (its due doc type already FOUND)
   * must not hold the single reserved slot forever just because it opens
   * soonest. RED before the alreadyComplete drop is added to
   * `orderAndCapCandidates`'s rank-2 branch; GREEN after.
   */
  it('a rank-2 row with nothing left to do (alreadyComplete) does not hold the reserved slot — the next row gets it instead', async () => {
    // `lastAttemptAt: null` deliberately — this isolates the alreadyComplete
    // drop from the rotation key (MAJOR-1): both rows are "never touched"
    // (lastActivityAt null, a tie), so without the alreadyComplete drop the
    // openDate tie-break alone would still hand `upcoming-done` the slot
    // (it opens soonest). Only the alreadyComplete drop removes it.
    vi.mocked(DocumentFetchStateRepository).mockImplementation(
      () =>
        ({
          listForIpo: vi.fn((ipoId: string) =>
            ipoId === 'upcoming-done' ? [{ id: 'r1', docType: 'DRHP', state: 'FOUND', lastAttemptAt: null }] : []
          ),
          update: vi.fn().mockResolvedValue(undefined),
        }) as never
    );
    dbExecuteMock.mockResolvedValue({
      rows: [
        candidateRow('open-1', 'OPEN'),
        // Soonest-opening but its only due doc type (DRHP) is already FOUND.
        { ...candidateRow('upcoming-done', 'UPCOMING'), open_date: daysAgo(-1) },
        { ...candidateRow('upcoming-due', 'UPCOMING'), open_date: daysAgo(-5) },
      ],
    });

    const summary = await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });

    // #1316: upcoming-due has zero document_fetch_state rows and is NOT
    // alreadyComplete, so the first-touch pass (not the old reservation)
    // reaches it; upcoming-done is excluded from first-touch by the same
    // `alreadyComplete !== true` guard the old reservation already had.
    const idsProcessed = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(idsProcessed).not.toContain('upcoming-done');
    expect(idsProcessed).toContain('upcoming-due');
    expect(summary.firstTouchProcessed).toBe(1);
    expect(summary.upcomingReserved).toBe(0);
  });
});

/**
 * #1316 (independent review, contract 3): the exact shape from the issue's
 * discriminating proof. 30 OPEN/CLOSED rows exhaust the discovery budget
 * after the first one; 4 UPCOMING rows have ZERO document_fetch_state rows
 * (never visited at all); 4 more UPCOMING rows are ALREADY touched (a real
 * `last_attempt_at`, not due for a re-visit this wake). Red on origin/main
 * (the old 1-slot reservation gives 1 of 4 the zero-row rows); green with
 * #1316's first-touch pass (all 4 zero-row rows visited in cycle 1, and the
 * 4 already-touched rows get no EXTRA slot beyond what the ranked walk would
 * give them).
 */
describe('#1316 — first-touch pass: every zero-row live IPO is visited before any already-touched row is re-walked', () => {
  it('30 OPEN/CLOSED (budget exhausted after the first) + 4 zero-row UPCOMING + 4 already-touched UPCOMING -> all 4 zero-row rows run in cycle 1; the touched rows get no extra slot', async () => {
    deriveLifecycleStageMock.mockImplementation((args: unknown) => (args as { status: string }).status);
    FEATURE_FLAGS.ENABLE_UPCOMING_DISCOVERY_RESERVATION = false;

    const zeroRowIds = Array.from({ length: 4 }, (_, i) => `zero-row-${i}`);
    const touchedIds = Array.from({ length: 4 }, (_, i) => `touched-${i}`);
    vi.mocked(DocumentFetchStateRepository).mockImplementation(
      () =>
        ({
          listForIpo: vi.fn((ipoId: string) =>
            touchedIds.includes(ipoId)
              ? [{ id: `${ipoId}-r1`, docType: 'DRHP', state: 'WANTED', lastAttemptAt: new Date('2026-09-01') }]
              : []
          ),
          update: vi.fn().mockResolvedValue(undefined),
        }) as never
    );

    const bulkRows = Array.from({ length: 30 }, (_, i) => candidateRow(`bulk-${i}`, i % 2 === 0 ? 'OPEN' : 'CLOSED'));
    const zeroRowRows = zeroRowIds.map((id, i) => ({ ...candidateRow(id, 'UPCOMING'), open_date: daysAgo(-(i + 1)) }));
    const touchedRows = touchedIds.map((id, i) => ({
      ...candidateRow(id, 'UPCOMING'),
      open_date: daysAgo(-(i + 10)),
    }));
    dbExecuteMock.mockResolvedValue({ rows: [...bulkRows, ...zeroRowRows, ...touchedRows] });

    // budgetMs small enough that the 30 OPEN/CLOSED rows alone exhaust it
    // after the first (the discovery clock here is a fixed `now` stub via
    // vi.useFakeTimers, so budgetMs: 0 reproduces "runs out after the first"
    // exactly like the other reservation tests in this file).
    const summary = await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });

    const idsProcessed = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    for (const id of zeroRowIds) {
      expect(idsProcessed).toContain(id);
    }
    // The already-touched rows are NOT due (no new document, same stage) and
    // get no extra slot from either the first-touch pass or the (disabled)
    // old reservation this cycle.
    for (const id of touchedIds) {
      expect(idsProcessed).not.toContain(id);
    }
    expect(summary.firstTouchProcessed).toBe(4);
    expect(summary.upcomingReserved).toBe(0);
  });
});

/**
 * Round 1 reviewer fix (MAJOR, Tier B review of PR #1331): the first-touch
 * pass's original deadline (`startedAt + wakeBudgetMs - PURGE_RESERVE_MS`,
 * ~18 of a 20-minute wake) left it free to run for nearly the WHOLE wake —
 * a large, slow batch of zero-row UPCOMING rows could burn that time and
 * starve the OPEN/CLOSED ranked walk below it for one wake, backwards from
 * spec §5.4 ("the live tier keeps absolute priority"). The pass is now
 * capped at `RESERVATION_CEILING_MS` (3 min) from its own start, the same
 * constant the purge/LISTED/UPCOMING post-budget-trip reservations already
 * use. RED if that cap is reverted to the old 18-minute bound (the 20
 * zero-row rows below, at 30s each, cost 600s — inside the old ~1080s bound
 * but outside the new 180s one).
 */
describe('#1316 round 1 fix — the first-touch pass is capped at RESERVATION_CEILING_MS, not the whole wake', () => {
  it('20 zero-row UPCOMING rows at 30s each (600s total) exceed the 3-min cap -> the pass stops at 6 rows, and OPEN/CLOSED still run in the SAME wake', async () => {
    deriveLifecycleStageMock.mockImplementation((args: unknown) => (args as { status: string }).status);

    const zeroRowIds = Array.from({ length: 20 }, (_, i) => `zero-${i}`);
    const rows = [
      candidateRow('open-1', 'OPEN'),
      candidateRow('closed-1', 'CLOSED'),
      ...zeroRowIds.map((id, i) => ({ ...candidateRow(id, 'UPCOMING'), open_date: daysAgo(-(i + 1)) })),
    ];
    dbExecuteMock.mockResolvedValue({ rows });

    // Fake clock: each zero-row visit costs 30s; OPEN/CLOSED visits are free
    // (isolates the assertion to the first-touch pass's own cap, not the
    // ranked walk's budget arithmetic).
    let clock = 0;
    const now = () => clock;
    runIpoMock.mockImplementation((ipo: { id: string }) => {
      if (ipo.id.startsWith('zero-')) clock += 30_000;
      return {
        ipoId: ipo.id,
        companyName: 'Test Co',
        stage: 'PRE_OPEN',
        skipped: false,
        skipReason: '',
        due: [],
        found: [],
        notYetFiled: [],
        notFound: [],
        blocked: [],
        notApplicable: [],
        superseded: [],
        leadManagers: [],
        attempts: [],
        networkCalls: 0,
      };
    });

    // Default wakeBudgetMs (20 min): the wake-based term of the deadline
    // (wakeBudgetMs - PURGE_RESERVE_MS = 18 min = 1,080,000ms) is far larger
    // than RESERVATION_CEILING_MS (180,000ms), so the ceiling is the binding
    // constraint being tested here. budgetMs (300,000ms = 5 min) sits
    // between the new cap's total spend (180,000ms, 6 rows) and the old
    // bound's total spend (600,000ms, all 20 rows) — the discriminator: post
    // fix, OPEN/CLOSED is reached inside budgetMs; pre-fix (18-min bound),
    // first-touch alone would burn past budgetMs before the ranked walk ever
    // starts, and OPEN/CLOSED would fall into the budget-trip/reservation
    // path instead of a normal visit.
    const summary = await runDocumentCycle({ budgetMs: 300_000, extractionBudgetMs: 999_999, now });

    // The first-touch pass's OWN counters prove it stopped at the cap,
    // independent of anything the ranked walk does afterward (the walk may
    // legitimately pick up a few more zero-row rows with its OWN remaining
    // budget — that is not what this test is about).
    expect(summary.firstTouchProcessed).toBe(6);
    expect(summary.firstTouchSkippedByDeadline).toBe(14);

    // The core assertion (the reviewer's actual concern): OPEN/CLOSED still
    // get a normal visit in THIS wake. Pre-fix (18-min bound), first-touch
    // alone would process all 20 zero-row rows (600,000ms, under the old
    // ~1,080,000ms bound) BEFORE the ranked walk starts, so by the time the
    // walk reaches open-1 at i=0 the clock (600,000ms) is already past
    // budgetMs (300,000ms) — the walk trips immediately and open-1/closed-1
    // fall into the budget-exhausted/reservation path (which does not cover
    // OPEN/CLOSED) instead of a normal visit. RED on the 18-min bound: this
    // assertion fails because idsProcessed never contains them.
    const idsProcessed = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(idsProcessed).toContain('open-1');
    expect(idsProcessed).toContain('closed-1');
  });
});

describe('W-124 round 2 — MAJOR-1: a complete LISTED row is excluded from every pass', () => {
  function listedRow(id: string, listingDate: string) {
    return { ...candidateRow(id, 'LISTED'), listing_date: listingDate };
  }

  // Every doc type `dueDocTypesForStage('LISTED')` accumulates, already
  // closed (FOUND — extraction is not enabled in this cycle, so FOUND is a
  // closed state) or already NOT_APPLICABLE for the two types LISTED retires
  // permanently (CORRIGENDUM/ADDENDUM) — this is what makes `planIpoCycle`
  // return `skipIpo: true` for this row.
  const COMPLETE_STATE_ROWS = [
    { id: 'r1', docType: 'DRHP', state: 'FOUND', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r2', docType: 'RHP', state: 'FOUND', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r3', docType: 'PRICE_BAND_AD', state: 'FOUND', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r4', docType: 'RATIOS_BASIS_ISSUE_PRICE', state: 'FOUND', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r5', docType: 'ANCHOR_ALLOCATION_REPORT', state: 'FOUND', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r6', docType: 'CORRIGENDUM', state: 'NOT_APPLICABLE', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r7', docType: 'PROSPECTUS', state: 'FOUND', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r8', docType: 'BASIS_OF_ALLOTMENT_AD', state: 'FOUND', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r9', docType: 'ADDENDUM', state: 'NOT_APPLICABLE', lastAttemptAt: new Date('2026-08-01') },
  ];

  it('the complete LISTED row never reaches runIpo, processPendingFilings, or the F4 tally', async () => {
    deriveLifecycleStageMock.mockImplementation((args: unknown) => (args as { status: string }).status);
    dbExecuteMock.mockResolvedValue({
      rows: [listedRow('listed-complete', daysAgo(1)), candidateRow('ipo-1', 'OPEN')],
    });
    vi.mocked(DocumentFetchStateRepository).mockImplementation(
      () =>
        ({
          listForIpo: vi.fn((ipoId: string) =>
            Promise.resolve(ipoId === 'listed-complete' ? COMPLETE_STATE_ROWS : [])
          ),
          update: vi.fn().mockResolvedValue(undefined),
        }) as never
    );
    const findByIpoMock = vi.fn().mockResolvedValue([]);
    vi.mocked(DocumentRepository).mockImplementation(() => ({ findByIPO: findByIpoMock }) as never);

    const summary = await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    const runIpoIds = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    const persistIds = processPendingFilingsMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    const tallyIds = findByIpoMock.mock.calls.map((c) => c[0]);

    expect(runIpoIds).not.toContain('listed-complete');
    expect(persistIds).not.toContain('listed-complete');
    expect(tallyIds).not.toContain('listed-complete');
    expect(runIpoIds).toContain('ipo-1');
    expect(summary.listedComplete).toBe(1);
  });
});

describe('#943 round 2: a LISTED row attempted at LISTED is run again only on a new document (OD-81 event 2)', () => {
  const ATTEMPTED = new Date('2026-09-20T00:00:00Z');
  const rowsAttemptedAtListed = [
    ...['DRHP', 'RHP', 'PRICE_BAND_AD', 'RATIOS_BASIS_ISSUE_PRICE', 'ANCHOR_ALLOCATION_REPORT', 'BASIS_OF_ALLOTMENT_AD'].map(
      (docType, i) => ({ id: `f${i}`, docType, state: 'FOUND', lastAttemptAt: ATTEMPTED })
    ),
    { id: 'n1', docType: 'CORRIGENDUM', state: 'NOT_APPLICABLE', lastAttemptAt: ATTEMPTED },
    { id: 'n2', docType: 'ADDENDUM', state: 'NOT_APPLICABLE', lastAttemptAt: ATTEMPTED },
    {
      id: 'p1',
      docType: 'PROSPECTUS',
      state: 'BLOCKED_ALL',
      attempts: 6,
      lastAttemptAt: ATTEMPTED,
      attemptedAtStage: 'LISTED',
      nextRetryAt: null,
    },
  ];

  it.each([
    ['no document seen since the attempt', new Date('2026-09-19T00:00:00Z'), false],
    ['a document first seen after the attempt', new Date('2026-09-21T00:00:00Z'), true],
  ])('%s -> runIpo called: %s', async (_label, uploadedAt, expectRun) => {
    deriveLifecycleStageMock.mockImplementation((args: unknown) => (args as { status: string }).status);
    dbExecuteMock.mockResolvedValue({
      rows: [{ ...candidateRow('listed-held', 'LISTED'), listing_date: daysAgo(1) }],
    });
    vi.mocked(DocumentFetchStateRepository).mockImplementation(
      () =>
        ({
          listForIpo: vi.fn(() => Promise.resolve(rowsAttemptedAtListed)),
          update: vi.fn().mockResolvedValue(undefined),
        }) as never
    );
    const findByIpoMock = vi.fn().mockResolvedValue([{ id: 'd1', uploadedAt }]);
    vi.mocked(DocumentRepository).mockImplementation(() => ({ findByIPO: findByIpoMock }) as never);

    const summary = await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });
    const runIpoIds = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(runIpoIds.includes('listed-held')).toBe(expectRun);
    expect(summary.listedComplete).toBe(expectRun ? 0 : 1);
  });
});

describe('W-124 round 2 — MAJOR-2: LISTED enrichment is bounded to listedCap * 4', () => {
  it('only enriches the first listedCap * 4 LISTED rows — store.listForIpo is called at most that many times for LISTED stage', async () => {
    deriveLifecycleStageMock.mockImplementation((args: unknown) => (args as { status: string }).status);
    process.env.DOCUMENT_CYCLE_LISTED_CAP = '1'; // bound = 1 * 4 = 4
    try {
      const listedRows = Array.from({ length: 10 }, (_, i) =>
        ({ ...candidateRow(`listed-${i}`, 'LISTED'), listing_date: daysAgo(i) })
      );
      dbExecuteMock.mockResolvedValue({ rows: listedRows });

      const listForIpoMock = vi.fn().mockResolvedValue([]);
      vi.mocked(DocumentFetchStateRepository).mockImplementation(
        () => ({ listForIpo: listForIpoMock, update: vi.fn().mockResolvedValue(undefined) }) as never
      );

      await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

      // Bounded to listedCap * 4 = 4 DISTINCT LISTED ipos enriched, never all
      // 10 — the cap admits at most 1 of those 4 into PASS 1, which re-fetches
      // `listForIpo` once more for that single winner (a separate call this
      // test does not care about); what matters is the enrichment loop itself
      // never touched more than 4 distinct LISTED ipoIds.
      const distinctIpoIds = new Set(listForIpoMock.mock.calls.map((c) => c[0]));
      expect(distinctIpoIds.size).toBeLessThanOrEqual(4);
      expect(listForIpoMock.mock.calls.length).toBeLessThanOrEqual(5);
    } finally {
      delete process.env.DOCUMENT_CYCLE_LISTED_CAP;
    }
  });
});

describe('Round 3 reviewer fix — the post-budget-trip reservation pass has its own deadline', () => {
  afterEach(() => {
    delete process.env.DOCUMENT_CYCLE_LISTED_CAP;
  });

  it('stops reserving LISTED rows once the reservation deadline is reached, counting the rest as listedReservedSkippedByDeadline', async () => {
    process.env.DOCUMENT_CYCLE_LISTED_CAP = '3';
    deriveLifecycleStageMock.mockImplementation((args: unknown) => (args as { status: string }).status);
    dbExecuteMock.mockResolvedValue({
      rows: [listedCandidateRow('listed-1'), listedCandidateRow('listed-2'), listedCandidateRow('listed-3')],
    });

    // Fake clock: each processCandidate call (via runIpoMock) advances it, so
    // the FIRST reserved LISTED visit fits inside a tiny wake budget and the
    // rest do not.
    let clock = 0;
    const now = () => clock;
    runIpoMock.mockImplementation((ipo: { id: string }) => {
      clock += 2 * 60_000; // 2 min per visit
      return {
        ipoId: ipo.id,
        companyName: 'Test Co',
        stage: 'LISTED',
        skipped: false,
        skipReason: '',
        due: [],
        found: [],
        notYetFiled: [],
        notFound: [],
        blocked: [],
        notApplicable: [],
        superseded: [],
        leadManagers: [],
        attempts: [],
        networkCalls: 0,
      };
    });

    // wakeBudgetMs=3min, PURGE_RESERVE_MS default 2min -> reservation deadline
    // = startedAt(0) + 1min, so only the first 2-minute-costing visit fits.
    const summary = await runDocumentCycle({
      budgetMs: 0,
      extractionBudgetMs: 999_999,
      wakeBudgetMs: 3 * 60_000,
      now,
    });

    expect(summary.listedReserved).toBe(3);
    expect(summary.listedProcessedAfterBudget).toBe(1);
    expect(summary.listedReservedSkippedByDeadline).toBe(2);
  });

  it('a fast reservation pass (finishes well inside the deadline) is unaffected — existing #328/W-136 behavior unchanged', async () => {
    process.env.DOCUMENT_CYCLE_LISTED_CAP = '2';
    deriveLifecycleStageMock.mockImplementation((args: unknown) => (args as { status: string }).status);
    dbExecuteMock.mockResolvedValue({
      rows: [listedCandidateRow('listed-1'), listedCandidateRow('listed-2'), listedCandidateRow('listed-3')],
    });

    const summary = await runDocumentCycle({ budgetMs: 0, extractionBudgetMs: 999_999 });

    expect(summary.listedProcessedAfterBudget).toBe(2);
    expect(summary.listedReserved).toBe(2);
    expect(summary.listedReservedSkippedByDeadline).toBe(0);
  });
});

describe('W-101 — PURGE_CANDIDATES_SQL', () => {
  it('casts status to text before upper() — no bare upper(i.status)', () => {
    expect(PURGE_CANDIDATES_SQL).toContain('i.status::text');
    expect(PURGE_CANDIDATES_SQL).not.toMatch(/upper\(i\.status\)/);
  });

  it('references only columns that exist on the ipos pgTable', () => {
    const referenced = [...new Set([...PURGE_CANDIDATES_SQL.matchAll(/\bi\.([a-zA-Z_]+)\b/g)].map((m) => m[1]))];
    expect(referenced.length).toBeGreaterThanOrEqual(3);

    const columns = getTableColumns(ipos);
    const validColumnNames = new Set(Object.values(columns).map((c: any) => c.name));

    const invalid = referenced.filter((name) => !validColumnNames.has(name));
    expect(invalid).toEqual([]);
  });
});

/**
 * W-135 — `enrichListedCandidates` must bound `maxToEnrich` to INCOMPLETE
 * LISTED rows only. Found on the 2026-09-04 staging soak: the newest LISTED
 * rows fill the bound every cycle even after they become complete, so older
 * LISTED rows past them are never enriched, never offered a cap slot, and
 * never get their documents fetched — permanent starvation until they leave
 * the live window (staging: `listedCap 2, listedEnriched 8, listedComplete
 * 0, listedSkippedUnenriched 9`, cycle after cycle).
 */
describe('W-135 — enrichListedCandidates counts only incomplete rows toward the enrichment bound', () => {
  const COMPLETE_STATE_ROWS = [
    { id: 'r1', docType: 'DRHP', state: 'FOUND', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r2', docType: 'RHP', state: 'FOUND', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r3', docType: 'PRICE_BAND_AD', state: 'FOUND', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r4', docType: 'RATIOS_BASIS_ISSUE_PRICE', state: 'FOUND', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r5', docType: 'ANCHOR_ALLOCATION_REPORT', state: 'FOUND', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r6', docType: 'CORRIGENDUM', state: 'NOT_APPLICABLE', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r7', docType: 'PROSPECTUS', state: 'FOUND', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r8', docType: 'BASIS_OF_ALLOTMENT_AD', state: 'FOUND', lastAttemptAt: new Date('2026-08-01') },
    { id: 'r9', docType: 'ADDENDUM', state: 'NOT_APPLICABLE', lastAttemptAt: new Date('2026-08-01') },
  ];

  it('17 LISTED rows, the newest 8 already complete, listedCap 2 -> the 9th/10th (oldest incomplete among the first 10) win the cap slots; listedComplete=8, listedSkippedUnenriched=0', async () => {
    deriveLifecycleStageMock.mockImplementation((args: unknown) => (args as { status: string }).status);
    process.env.DOCUMENT_CYCLE_LISTED_CAP = '2'; // bound = 2 * 4 = 8 INCOMPLETE rows
    try {
      // Newest-first (listing_date desc, matching the SQL order): indices
      // 0-7 are complete, 8-16 are incomplete.
      const listedRows = Array.from({ length: 17 }, (_, i) => ({
        ...candidateRow(`listed-${i}`, 'LISTED'),
        listing_date: daysAgo(i),
      }));
      dbExecuteMock.mockResolvedValue({ rows: listedRows });

      vi.mocked(DocumentFetchStateRepository).mockImplementation(
        () =>
          ({
            listForIpo: vi.fn((ipoId: string) => {
              const idx = Number(ipoId.replace('listed-', ''));
              return Promise.resolve(idx < 8 ? COMPLETE_STATE_ROWS : []);
            }),
            update: vi.fn().mockResolvedValue(undefined),
          }) as never
      );
      const findByIpoMock = vi.fn().mockResolvedValue([]);
      vi.mocked(DocumentRepository).mockImplementation(() => ({ findByIPO: findByIpoMock }) as never);

      const summary = await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

      const runIpoIds = runIpoMock.mock.calls.map((c) => (c[0] as { id: string }).id);
      // The two cap slots must go to the oldest INCOMPLETE rows reached
      // (listed-8, listed-9), not be starved by the 8 complete rows ahead
      // of them filling the old (wrong) bound.
      expect(runIpoIds).toContain('listed-8');
      expect(runIpoIds).toContain('listed-9');
      expect(summary.listedComplete).toBe(8);
      expect(summary.listedSkippedUnenriched).toBe(0);
    } finally {
      delete process.env.DOCUMENT_CYCLE_LISTED_CAP;
    }
  });

  it('a visit ceiling still bounds the N+1 even when every LISTED row is complete — rows past the ceiling are listedSkippedUnenriched', async () => {
    deriveLifecycleStageMock.mockImplementation((args: unknown) => (args as { status: string }).status);
    process.env.DOCUMENT_CYCLE_LISTED_CAP = '2';
    try {
      const totalRows = 250; // > LISTED_ENRICH_VISIT_CEILING (200)
      // All within the 10-day live window (unlike the ordering tests above) —
      // this test is about the visit ceiling, not the live-window filter, so
      // every row must actually reach `enrichListedCandidates` as a candidate.
      const listedRows = Array.from({ length: totalRows }, (_, i) => ({
        ...candidateRow(`listed-${i}`, 'LISTED'),
        listing_date: daysAgo(1),
      }));
      dbExecuteMock.mockResolvedValue({ rows: listedRows });

      const listForIpoMock = vi.fn().mockResolvedValue(COMPLETE_STATE_ROWS); // every row complete
      vi.mocked(DocumentFetchStateRepository).mockImplementation(
        () => ({ listForIpo: listForIpoMock, update: vi.fn().mockResolvedValue(undefined) }) as never
      );
      vi.mocked(DocumentRepository).mockImplementation(() => ({ findByIPO: vi.fn().mockResolvedValue([]) }) as never);

      const summary = await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

      const distinctIpoIds = new Set(listForIpoMock.mock.calls.map((c) => c[0]));
      expect(distinctIpoIds.size).toBeLessThanOrEqual(200);
      expect(summary.listedSkippedUnenriched).toBeGreaterThan(0);
    } finally {
      delete process.env.DOCUMENT_CYCLE_LISTED_CAP;
    }
  });
});

// Item 5 slice s4 -- the field-plan generation pass (PASS 3), gated by
// FEATURE_FLAGS.ENABLE_FIELD_PLAN. MUTATION (b) target: "ignore the flag" --
// if the pass ever stops checking the flag, the first test here goes red.
describe('Item 5 slice s4 — field-plan generation pass gated by ENABLE_FIELD_PLAN', () => {
  beforeEach(() => {
    dbExecuteMock.mockResolvedValue({ rows: [candidateRow('ipo-1'), candidateRow('ipo-2')] });
    // A prior describe block (W-135) installs an `ipoId`-parsing
    // `listForIpo`/`findByIPO` mockImplementation via `vi.mocked(...)` —
    // `vi.clearAllMocks()` (the file-level beforeEach) clears CALL HISTORY
    // but never restores the original mockImplementation, so that override
    // otherwise leaks forward and starves this suite's plain 'ipo-1'/'ipo-2'
    // candidates down to zero via the unrelated LISTED-enrichment path.
    vi.mocked(DocumentFetchStateRepository).mockImplementation(
      () =>
        ({
          listForIpo: vi.fn().mockResolvedValue([]),
          update: vi.fn().mockResolvedValue(undefined),
        }) as never
    );
    vi.mocked(DocumentRepository).mockImplementation(
      () => ({ findByIPO: vi.fn().mockResolvedValue([]) }) as never
    );
  });

  afterEach(() => {
    FEATURE_FLAGS.ENABLE_FIELD_PLAN = false;
  });

  it('the flag OFF means zero rows written -- upsertGeneratedRows is never called', async () => {
    FEATURE_FLAGS.ENABLE_FIELD_PLAN = false;

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(upsertGeneratedRowsMock).not.toHaveBeenCalled();
  });

  it('the flag ON calls upsertGeneratedRows for each candidate the cycle already selected', async () => {
    FEATURE_FLAGS.ENABLE_FIELD_PLAN = true;

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    // Two candidates (ipo-1, ipo-2) from the stubbed CANDIDATE_IPOS_SQL rows
    // above -- no new selection logic, the same `candidates` array pass 1/2
    // already iterate.
    expect(upsertGeneratedRowsMock).toHaveBeenCalledTimes(2);
  });

  // Review fix (Tier B, #693): PASS 3 had no wall-clock ceiling -- a bare
  // `for (const ipo of candidates)` with no deadline check, while PASS 1
  // checks budgetMs and PASS 2 checks extractionBudgetMs. This test fails
  // if that check is ever removed again.
  it('with a deadline already exceeded, NO candidate is processed and the reason is logged', async () => {
    FEATURE_FLAGS.ENABLE_FIELD_PLAN = true;
    const warnSpy = vi.spyOn(logger, 'warn');

    // fieldPlanBudgetMs: 0 mirrors extractionBudgetMs's explicit-override
    // shape exactly -- the deadline is already exceeded before the loop's
    // first iteration, at `now() - fieldPlanStartedAt (0) >= 0`.
    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999, fieldPlanBudgetMs: 0 });

    expect(upsertGeneratedRowsMock).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ fieldPlanGenBudgetMs: 0 }),
      expect.stringContaining('Field-plan generation skipped')
    );
  });

  // Review Low (#693): the try/catch's per-IPO isolation looked right but
  // was never asserted -- inferred is not asserted.
  // The reconciled-not-regenerated proof reads TWO consecutive wakes: rows
  // inserted on the first, zero on the second with the table unchanged. That
  // second wake is only evidence if the pass SAYS it ran -- a summary gated on
  // `rowsInserted > 0` logs nothing on exactly the cycle the proof depends on,
  // making "generated nothing because everything was already planned"
  // indistinguishable from "PASS 2.5 never ran at all".
  it('a cycle that inserts ZERO rows still logs its summary — silence must not be ambiguous', async () => {
    FEATURE_FLAGS.ENABLE_FIELD_PLAN = true;
    upsertGeneratedRowsMock.mockResolvedValue({ inserted: 0, updated: 0 });
    const infoSpy = vi.spyOn(logger, 'info');

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(upsertGeneratedRowsMock).toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledWith(
      expect.objectContaining({ rowsInserted: 0, failed: 0 }),
      expect.stringContaining('PASS 2.5 field-plan generation summary')
    );
  });

  // Tier A review MAJOR-1: `rowsReranked` is an OPERATOR-FACING number
  // (signal-ownership R1 -- a count a human reads must not be able to
  // silently break). Nothing asserted this field at all before this test
  // (`git grep -rn "rowsReranked" scraper/tests/` returned nothing), which
  // is exactly how `0 + undefined = NaN` -- pino serializes NaN to `null` --
  // reached the log line unnoticed: every mock in this suite still returned
  // the pre-S7 `{ inserted }` shape with no `updated` field.
  it('rowsReranked accumulates a real number across candidates, never NaN/undefined', async () => {
    FEATURE_FLAGS.ENABLE_FIELD_PLAN = true;
    upsertGeneratedRowsMock
      .mockResolvedValueOnce({ inserted: 1, updated: 4 })
      .mockResolvedValueOnce({ inserted: 0, updated: 2 });
    const infoSpy = vi.spyOn(logger, 'info');

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    // Two candidates (ipo-1, ipo-2) -- 4 + 2 = 6, never NaN, never undefined.
    expect(upsertGeneratedRowsMock).toHaveBeenCalledTimes(2);
    expect(infoSpy).toHaveBeenCalledWith(
      expect.objectContaining({ rowsInserted: 1, rowsReranked: 6, failed: 0 }),
      expect.stringContaining('PASS 2.5 field-plan generation summary')
    );
    const loggedSummary = infoSpy.mock.calls.find(
      (call) => typeof call[1] === 'string' && call[1].includes('PASS 2.5 field-plan generation summary')
    )![0] as { rowsReranked: unknown };
    expect(typeof loggedSummary.rowsReranked).toBe('number');
    expect(Number.isNaN(loggedSummary.rowsReranked)).toBe(false);
  });

  // Direct regression test for the `?? 0` guard itself: a caller (or an
  // un-migrated mock, exactly what four test files still had before this
  // fix) returning the PRE-S7 shape `{ inserted }` with no `updated` field
  // must not turn `rowsReranked` into NaN -- which pino would then log as
  // `null` to an operator (signal-ownership R1). This does not rely on any
  // OTHER file's mock shape; it feeds the old shape directly.
  it('a caller/mock still returning the pre-S7 { inserted } shape (no updated) never produces NaN', async () => {
    FEATURE_FLAGS.ENABLE_FIELD_PLAN = true;
    upsertGeneratedRowsMock
      .mockResolvedValueOnce({ inserted: 2 } as unknown as { inserted: number; updated: number })
      .mockResolvedValueOnce({ inserted: 0, updated: 3 });
    const infoSpy = vi.spyOn(logger, 'info');

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    const loggedSummary = infoSpy.mock.calls.find(
      (call) => typeof call[1] === 'string' && call[1].includes('PASS 2.5 field-plan generation summary')
    )![0] as { rowsReranked: unknown };
    expect(typeof loggedSummary.rowsReranked).toBe('number');
    expect(Number.isNaN(loggedSummary.rowsReranked)).toBe(false);
    expect(loggedSummary.rowsReranked).toBe(3); // 0 (guarded) + 3, never NaN
  });

  it('one IPO throwing during upsertGeneratedRows does not stop a sibling IPO from getting its rows', async () => {
    FEATURE_FLAGS.ENABLE_FIELD_PLAN = true;
    upsertGeneratedRowsMock.mockImplementationOnce(() => {
      throw new Error('boom -- ipo-1 upsert failed');
    });
    upsertGeneratedRowsMock.mockResolvedValueOnce({ inserted: 3, updated: 0 });

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    // Both candidates were still offered to the pass -- ipo-1's throw did
    // not break the loop before ipo-2's turn.
    expect(upsertGeneratedRowsMock).toHaveBeenCalledTimes(2);
  });

  // Coordinator review: the pre-loop test above only kills the
  // `fieldPlanBudgetMs <= 0` guard -- it proves the pass skips when there
  // was NO budget to begin with, not that a pass which RUNS TOO LONG stops
  // mid-loop. This test targets the BETWEEN-IPO check itself
  // (`now() - fieldPlanStartedAt >= fieldPlanGenBudgetMs`), the one that
  // actually protects a candidate set that grows or a DB latency spike.
  // Same fake-clock pattern as the W-136 LISTED-reservation-deadline test
  // above: a mutable `clock`, `now = () => clock`, advanced by the mock the
  // loop calls each iteration -- not a fixed now() call-count sequence,
  // which would be brittle to any unrelated now() call added elsewhere in
  // the cycle.
  it('a clock that advances past the budget PARTWAY THROUGH stops the loop -- later candidates are not offered and the reason is logged', async () => {
    FEATURE_FLAGS.ENABLE_FIELD_PLAN = true;
    dbExecuteMock.mockResolvedValue({
      rows: [candidateRow('ipo-1'), candidateRow('ipo-2'), candidateRow('ipo-3')],
    });
    const warnSpy = vi.spyOn(logger, 'warn');

    let clock = 0;
    const now = () => clock;
    upsertGeneratedRowsMock.mockImplementation(() => {
      clock += 100; // each upsert call "takes" 100ms
      return Promise.resolve({ inserted: 1, updated: 0 });
    });

    // fieldPlanBudgetMs: 150 -- fits candidate 1 (0ms elapsed at its check),
    // does NOT fit candidate 2 or 3 (100ms already elapsed exceeds nothing
    // yet, but by candidate 2's check the loop has already spent 100ms and
    // the NEXT iteration's check trips at 100 < 150 -- so give it one more
    // margin: use budget 50 so candidate 1's post-call 100ms already trips
    // candidate 2's pre-iteration check).
    await runDocumentCycle({
      budgetMs: 999_999,
      extractionBudgetMs: 999_999,
      fieldPlanBudgetMs: 50,
      now,
    });

    // Only ipo-1 was offered -- the loop BROKE before ipo-2/ipo-3's turn,
    // it did not skip one and continue to the next.
    expect(upsertGeneratedRowsMock).toHaveBeenCalledTimes(1);
    expect(upsertGeneratedRowsMock).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ ipoId: 'ipo-1' })])
    );
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ fieldPlanGenBudgetMs: 50, processed: 1, remaining: 2 }),
      expect.stringContaining('Field-plan generation budget exhausted')
    );
  });
});

// #771 round 3 review (MAJOR): an extractor-version bump re-opened ~91 COMPLETED
// staging documents; the 3-slot budget went to them in lifecycle order, so a
// NEW RHP of a later-ranked (UPCOMING) IPO waited days behind re-reads.
describe('#771 r3 — never-read documents take the spawn budget before version re-reads', () => {
  it('ipo-1 holds 5 re-reads, ipo-2 one new RHP; budget 3 -> the new RHP is spawned in the first cycle', async () => {
    const docs: Record<string, { fresh: number; rereads: number }> = {
      'ipo-1': { fresh: 0, rereads: 5 },
      'ipo-2': { fresh: 1, rereads: 0 },
    };
    const spawnedBy: Record<string, { fresh: number; rereads: number }> = {
      'ipo-1': { fresh: 0, rereads: 0 },
      'ipo-2': { fresh: 0, rereads: 0 },
    };
    // Mirrors processPendingFilings' phase contract (pinned by its own unit
    // tests in filing-auto-persist.test.ts): 'fresh' spawns never-read
    // documents only and reports the re-reads it held back; 'rereads' spawns
    // re-reads only; both draw on the one shared counter.
    processPendingFilingsMock.mockImplementation(
      async (ipo: { id: string }, deps: { spawnBudget?: { remaining: number; phase?: string } } | undefined) => {
        const b = deps!.spawnBudget!;
        const d = docs[ipo.id];
        let spawned = 0;
        const take = (kind: 'fresh' | 'rereads') => {
          while (d[kind] > 0 && b.remaining > 0) {
            d[kind] -= 1;
            b.remaining -= 1;
            spawnedBy[ipo.id][kind] += 1;
            spawned += 1;
          }
        };
        if (b.phase !== 'rereads') take('fresh');
        if (b.phase !== 'fresh') take('rereads');
        return {
          ipoId: ipo.id, considered: 0, extracted: 0, persisted: 0, failed: 0, skipped: [], spawned,
          skippedBudget: 0, anchorsConsidered: 0, anchorsSpawned: 0, anchorsPersisted: 0,
          anchorsManualReview: 0, anchorsFailed: 0,
          rereadsDeferred: b.phase === 'fresh' ? d.rereads : 0,
        };
      }
    );

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(spawnedBy['ipo-2'].fresh).toBe(1);
    expect(spawnedBy['ipo-1'].rereads).toBe(2);
    // #1247 item 1: an extra leading call to ipo-1 (the reservation pre-pass,
    // phase 'rereads', capped to 1 slot) now comes before the fresh pass —
    // see the '#1247 item 1' describe block below for the reservation math.
    const phases = processPendingFilingsMock.mock.calls.map(
      (c) => `${(c[0] as { id: string }).id}`
    );
    expect(phases).toEqual(['ipo-1', 'ipo-1', 'ipo-2', 'ipo-1']);
  });
});

// #1247 item 1 (owner-approved 2026-09-28): never-read documents took the
// WHOLE cycle budget before re-reads got anything, so a busy week of new
// filings (~7.4/day against 9 slots/day) starved the 22 re-opened RHP/DRHP
// re-reads for weeks. Fix: reserve exactly 1 spawn slot per cycle for
// re-reads whenever at least one is pending; never-read documents still get
// first call on the rest, and either side gets the whole budget when the
// other has nothing pending.
//
// Spec basis: `docs/design/data-sourcing-pull-model.md` lines 370-372 name
// `DEFAULT_MAX_SPAWNS_PER_CYCLE = 3` filings + `DEFAULT_ANCHOR_MAX_SPAWNS_PER_CYCLE
// = 1` anchor per cycle; OD-19 names three data-job runs a day (00:00, 08:00,
// 14:00 IST) — 3 cycles/day x 3 slots/cycle = 9 filing slots/day, matching
// the brief's measured 9 slots/day. OD-33 ("never rescrape the same
// document... only a new document") and OD-65/OD-91 (no re-read of a settled
// field) govern WHETHER a document is re-read, not how the cycle's spawn
// budget is split between never-read and re-read candidates once both are
// pending — the spec is silent on that split. This reservation is therefore
// a best-practice implementation choice (a fixed floor, not a percentage),
// not a spec requirement.
describe('#1247 item 1 — one reserved spawn slot for re-reads per document cycle', () => {
  it('budget 3, 5 never-read + 5 re-reads pending -> 2 never-read + 1 re-read spawned (red on main: 3 + 0)', async () => {
    dbExecuteMock.mockResolvedValue({ rows: [candidateRow('ipo-1'), candidateRow('ipo-2')] });
    const docs: Record<string, { fresh: number; rereads: number }> = {
      'ipo-1': { fresh: 5, rereads: 0 },
      'ipo-2': { fresh: 0, rereads: 5 },
    };
    const spawnedBy: Record<string, { fresh: number; rereads: number }> = {
      'ipo-1': { fresh: 0, rereads: 0 },
      'ipo-2': { fresh: 0, rereads: 0 },
    };
    processPendingFilingsMock.mockImplementation(
      async (ipo: { id: string }, deps: { spawnBudget?: { remaining: number; phase?: string } } | undefined) => {
        const b = deps!.spawnBudget!;
        const d = docs[ipo.id];
        let spawned = 0;
        const take = (kind: 'fresh' | 'rereads') => {
          while (d[kind] > 0 && b.remaining > 0) {
            d[kind] -= 1;
            b.remaining -= 1;
            spawnedBy[ipo.id][kind] += 1;
            spawned += 1;
          }
        };
        if (b.phase !== 'rereads') take('fresh');
        if (b.phase !== 'fresh') take('rereads');
        return {
          ipoId: ipo.id, considered: 0, extracted: 0, persisted: 0, failed: 0, skipped: [], spawned,
          skippedBudget: 0, anchorsConsidered: 0, anchorsSpawned: 0, anchorsPersisted: 0,
          anchorsManualReview: 0, anchorsFailed: 0,
          rereadsDeferred: b.phase === 'fresh' ? d.rereads : 0,
        };
      }
    );

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    const totalFresh = spawnedBy['ipo-1'].fresh + spawnedBy['ipo-2'].fresh;
    const totalRereads = spawnedBy['ipo-1'].rereads + spawnedBy['ipo-2'].rereads;
    expect(totalFresh).toBe(2);
    expect(totalRereads).toBe(1);
  });

  it('budget 3, 0 never-read + 5 re-reads pending -> 3 re-reads spawned (all slots, nothing to reserve them from)', async () => {
    dbExecuteMock.mockResolvedValue({ rows: [candidateRow('ipo-1')] });
    const docs: Record<string, { fresh: number; rereads: number }> = { 'ipo-1': { fresh: 0, rereads: 5 } };
    const spawnedBy: Record<string, { fresh: number; rereads: number }> = { 'ipo-1': { fresh: 0, rereads: 0 } };
    processPendingFilingsMock.mockImplementation(
      async (ipo: { id: string }, deps: { spawnBudget?: { remaining: number; phase?: string } } | undefined) => {
        const b = deps!.spawnBudget!;
        const d = docs[ipo.id];
        let spawned = 0;
        const take = (kind: 'fresh' | 'rereads') => {
          while (d[kind] > 0 && b.remaining > 0) {
            d[kind] -= 1;
            b.remaining -= 1;
            spawnedBy[ipo.id][kind] += 1;
            spawned += 1;
          }
        };
        if (b.phase !== 'rereads') take('fresh');
        if (b.phase !== 'fresh') take('rereads');
        return {
          ipoId: ipo.id, considered: 0, extracted: 0, persisted: 0, failed: 0, skipped: [], spawned,
          skippedBudget: 0, anchorsConsidered: 0, anchorsSpawned: 0, anchorsPersisted: 0,
          anchorsManualReview: 0, anchorsFailed: 0,
          rereadsDeferred: b.phase === 'fresh' ? d.rereads : 0,
        };
      }
    );

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(spawnedBy['ipo-1'].rereads).toBe(3);
    expect(spawnedBy['ipo-1'].fresh).toBe(0);
  });

  it('budget 3, 5 never-read + 0 re-reads pending -> 3 never-read spawned (all slots, nothing pending to reserve for)', async () => {
    dbExecuteMock.mockResolvedValue({ rows: [candidateRow('ipo-1')] });
    const docs: Record<string, { fresh: number; rereads: number }> = { 'ipo-1': { fresh: 5, rereads: 0 } };
    const spawnedBy: Record<string, { fresh: number; rereads: number }> = { 'ipo-1': { fresh: 0, rereads: 0 } };
    processPendingFilingsMock.mockImplementation(
      async (ipo: { id: string }, deps: { spawnBudget?: { remaining: number; phase?: string } } | undefined) => {
        const b = deps!.spawnBudget!;
        const d = docs[ipo.id];
        let spawned = 0;
        const take = (kind: 'fresh' | 'rereads') => {
          while (d[kind] > 0 && b.remaining > 0) {
            d[kind] -= 1;
            b.remaining -= 1;
            spawnedBy[ipo.id][kind] += 1;
            spawned += 1;
          }
        };
        if (b.phase !== 'rereads') take('fresh');
        if (b.phase !== 'fresh') take('rereads');
        return {
          ipoId: ipo.id, considered: 0, extracted: 0, persisted: 0, failed: 0, skipped: [], spawned,
          skippedBudget: 0, anchorsConsidered: 0, anchorsSpawned: 0, anchorsPersisted: 0,
          anchorsManualReview: 0, anchorsFailed: 0,
          rereadsDeferred: b.phase === 'fresh' ? d.rereads : 0,
        };
      }
    );

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(spawnedBy['ipo-1'].fresh).toBe(3);
    expect(spawnedBy['ipo-1'].rereads).toBe(0);
  });

  // #1247 item 4: the reservation split above calls `processPendingFilings`
  // for the SAME IPO up to three times in one cycle (reservation pre-pass,
  // fresh pass, re-read top-up) when it holds both a pending anchor and a
  // pending re-read — without a guard, its anchor (not phase-filtered like
  // filing documents) would be tried on every one of those calls.
  it('an IPO with a pending anchor AND a pending re-read has its anchor tried at most once this cycle', async () => {
    dbExecuteMock.mockResolvedValue({ rows: [candidateRow('ipo-1')] });
    let anchorAttempts = 0;
    // `deps` (autoPersistDeps) is ONE shared mutable object reused across every
    // call this cycle (like `spawnBudget`) — `mock.calls[i][1]` would all read
    // back the SAME final `skipAnchorPass` value if inspected after the fact,
    // so the flag actually observed by each call is captured here instead.
    const skipFlagsObserved: boolean[] = [];
    processPendingFilingsMock.mockImplementation(
      async (
        ipo: { id: string },
        deps: { spawnBudget?: { remaining: number; phase?: string }; skipAnchorPass?: boolean } | undefined
      ) => {
        const b = deps!.spawnBudget!;
        skipFlagsObserved.push(Boolean(deps!.skipAnchorPass));
        let spawned = 0;
        if (b.phase !== 'fresh' && b.remaining > 0) {
          b.remaining -= 1;
          spawned = 1;
        }
        let anchorsSpawned = 0;
        if (!deps!.skipAnchorPass) {
          anchorAttempts += 1;
          anchorsSpawned = 1;
        }
        return {
          ipoId: ipo.id, considered: 0, extracted: 0, persisted: 0, failed: 0, skipped: [], spawned,
          skippedBudget: 0,
          anchorsConsidered: deps!.skipAnchorPass ? 0 : 1,
          anchorsSpawned, anchorsPersisted: 0, anchorsManualReview: 0, anchorsFailed: 0,
          rereadsDeferred: b.phase === 'fresh' ? 1 : 0,
        };
      }
    );

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(skipFlagsObserved.length).toBeGreaterThan(1);
    expect(anchorAttempts).toBe(1);
    expect(skipFlagsObserved[0]).toBe(false);
    expect(skipFlagsObserved.slice(1).every(Boolean)).toBe(true);
  });

  // #1247 r1 review (MINOR-1): before this, a busy box only ended the ONE
  // IPO's own call (inside `processPendingFilings`) — `document-cycle.ts`'s
  // loop moved on to the NEXT IPO's call, which would just hit the same box
  // lock again ~90s later. A cycle with many candidate IPOs could wait ~90s
  // at each one instead of stopping on the first busy signal.
  it('a busy box ends the WHOLE extraction pass for this cycle, not just the current IPO — no further candidate is offered', async () => {
    dbExecuteMock.mockResolvedValue({
      rows: [candidateRow('ipo-1'), candidateRow('ipo-2'), candidateRow('ipo-3')],
    });
    processPendingFilingsMock.mockImplementation(async (ipo: { id: string }) => ({
      ipoId: ipo.id, considered: 0, extracted: 0, persisted: 0, failed: 0, skipped: [], spawned: 0,
      skippedBudget: 0, anchorsConsidered: 0, anchorsSpawned: 0, anchorsPersisted: 0,
      anchorsManualReview: 0, anchorsFailed: 0, boxBusy: true,
    }));

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    // Exactly one call (the reservation pre-pass's first candidate) — every
    // remaining candidate, in every remaining pass, is left untouched.
    expect(processPendingFilingsMock).toHaveBeenCalledTimes(1);
  });

  // #1247 r1 review (MINOR-2): before this, an exception thrown by ONE IPO's
  // call was swallowed by `callOnce`'s try/catch but its `undefined` return
  // was then treated IDENTICALLY to "extraction budget tripped" by every
  // loop — so a single IPO's throw silently cancelled the rest of the cycle,
  // although the log line claimed "continuing the cycle". The old single-pass
  // loop caught per IPO and moved on; this restores that.
  it('an exception in one IPO does not stop the pass — the next IPO in the same pass still gets its call (log says "continuing the cycle")', async () => {
    dbExecuteMock.mockResolvedValue({ rows: [candidateRow('ipo-1'), candidateRow('ipo-2')] });
    processPendingFilingsMock.mockImplementation(async (ipo: { id: string }) => {
      if (ipo.id === 'ipo-1') throw new Error('boom — simulated per-IPO failure');
      return {
        ipoId: ipo.id, considered: 0, extracted: 0, persisted: 0, failed: 0, skipped: [], spawned: 0,
        skippedBudget: 0, anchorsConsidered: 0, anchorsSpawned: 0, anchorsPersisted: 0,
        anchorsManualReview: 0, anchorsFailed: 0,
      };
    });

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    const idsOffered = processPendingFilingsMock.mock.calls.map((c) => (c[0] as { id: string }).id);
    expect(idsOffered).toContain('ipo-2');
  });

  // #1247 r2 review: the MAJOR fix (attempted-document dedup) is only real if
  // the SAME Set instance is threaded through the reservation pre-pass, the
  // fresh pass AND the re-read top-up pass — a fresh Set per call would defeat
  // the whole point silently (all other tests stay green if this wiring is
  // deleted, since none of them assert on the deps object itself).
  it('every processPendingFilings call this cycle receives the SAME defined attemptedDocumentIds Set (pre-pass, fresh, and top-up)', async () => {
    dbExecuteMock.mockResolvedValue({ rows: [candidateRow('ipo-1')] });
    const docs = { fresh: 5, rereads: 5 };
    processPendingFilingsMock.mockImplementation(
      async (ipo: { id: string }, deps: { spawnBudget?: { remaining: number; phase?: string } } | undefined) => {
        const b = deps!.spawnBudget!;
        const take = (kind: 'fresh' | 'rereads') => {
          while (docs[kind] > 0 && b.remaining > 0) {
            docs[kind] -= 1;
            b.remaining -= 1;
          }
        };
        if (b.phase !== 'rereads') take('fresh');
        if (b.phase !== 'fresh') take('rereads');
        return {
          ipoId: ipo.id, considered: 0, extracted: 0, persisted: 0, failed: 0, skipped: [], spawned: 0,
          skippedBudget: 0, anchorsConsidered: 0, anchorsSpawned: 0, anchorsPersisted: 0,
          anchorsManualReview: 0, anchorsFailed: 0,
          rereadsDeferred: b.phase === 'fresh' ? docs.rereads : 0,
        };
      }
    );

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    const sets = processPendingFilingsMock.mock.calls.map(
      (c) => (c[1] as { attemptedDocumentIds?: Set<string> }).attemptedDocumentIds
    );
    expect(sets.length).toBeGreaterThan(1); // pre-pass + fresh + top-up all ran
    expect(sets.every((s) => s !== undefined)).toBe(true);
    expect(sets.every((s) => s === sets[0])).toBe(true);
  });
});

// PR #1472 round 1 (MAJOR-3): the item 45 re-read ORDER inside runDocumentCycle itself, with the
// real selectRereadCandidates / orderForRereads / planRereadPasses and the real projected purge date
// (document-store's projectPurgeDueAt). The db answers the two re-read queries by their own text.
describe('PR #1472 r1 — item 45 re-read order inside runDocumentCycle', () => {
  type Pending = { fresh: number; rereads: number };
  const queryText = (q: unknown): string => {
    try {
      return JSON.stringify(q);
    } catch {
      return String(q);
    }
  };
  const rereadRow = (id: string) => ({
    // Closed two days ago: inside the D177 re-read window, whether or not the cycle lists it.
    id, companyName: id, slug: id, segment: 'MAINBOARD', status: 'CLOSED', closeDate: daysAgo(2),
    documentId: `doc-${id}`, type: 'RHP', sha256: `${id}`.padEnd(64, '0'), recordedVersion: null,
  });
  const purgeRow = (id: string, latestExtractedAt: string) => ({
    id, close_date: daysAgo(10), status: 'CLOSED', unread_count: 0, textless_count: 0,
    latest_extracted_at: latestExtractedAt, document_count: 1, unextracted_count: 0, purge_eligible: true,
  });
  function wire(cycleIds: string[], rereadIds: string[], purge: Record<string, string>) {
    dbExecuteMock.mockImplementation(async (q: unknown) => {
      const text = queryText(q);
      if (text.includes('recordedVersion')) return { rows: rereadIds.map(rereadRow) };
      if (text.includes('d3.sha256')) return { rows: Object.entries(purge).map(([id, at]) => purgeRow(id, at)) };
      return { rows: cycleIds.map((id) => candidateRow(id)) };
    });
  }
  function phaseAwareMock(docs: Record<string, Pending>, calls: Array<{ id: string; phase?: string }>) {
    const spawnedBy: Record<string, Pending> = {};
    processPendingFilingsMock.mockImplementation(
      async (ipo: { id: string }, deps: { spawnBudget?: { remaining: number; phase?: string } } | undefined) => {
        const b = deps!.spawnBudget!;
        const d = docs[ipo.id] ?? { fresh: 0, rereads: 0 };
        spawnedBy[ipo.id] ??= { fresh: 0, rereads: 0 };
        calls.push({ id: ipo.id, phase: b.phase });
        let spawned = 0;
        const take = (kind: 'fresh' | 'rereads') => {
          while (d[kind] > 0 && b.remaining > 0) {
            d[kind] -= 1;
            b.remaining -= 1;
            spawnedBy[ipo.id][kind] += 1;
            spawned += 1;
          }
        };
        if (b.phase !== 'rereads') take('fresh');
        if (b.phase !== 'fresh') take('rereads');
        return {
          ipoId: ipo.id, considered: 0, extracted: 0, persisted: 0, failed: 0, skipped: [], spawned,
          skippedBudget: 0, anchorsConsidered: 0, anchorsSpawned: 0, anchorsPersisted: 0,
          anchorsManualReview: 0, anchorsFailed: 0,
          rereadsDeferred: b.phase === 'fresh' ? d.rereads : 0,
        };
      }
    );
    return spawnedBy;
  }

  it('never-read live documents keep their slots; the reservation goes to the soonest-purged re-read; out-of-window never joins the fresh pass', async () => {
    // ipo-1 is live (in the cycle) with 2 never-read docs + 1 re-read, files kept until 09-22;
    // out-1 is outside the live window, its files purge NOW (last read 2026-09-01).
    wire(['ipo-1'], ['ipo-1', 'out-1'], { 'ipo-1': '2026-09-15T00:00:00Z', 'out-1': '2026-09-01T00:00:00Z' });
    const calls: Array<{ id: string; phase?: string }> = [];
    const spawnedBy = phaseAwareMock({ 'ipo-1': { fresh: 2, rereads: 1 }, 'out-1': { fresh: 0, rereads: 2 } }, calls);

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(calls[0]).toEqual({ id: 'out-1', phase: 'rereads' }); // reservation follows the re-read order
    expect(spawnedBy['out-1'].rereads).toBe(1);
    expect(spawnedBy['ipo-1'].fresh).toBe(2); // the fresh pass still gets every remaining slot
    expect(calls.filter((c) => c.phase === 'fresh').map((c) => c.id)).toEqual(['ipo-1']);
  });

  it('the top-up visits deferred re-reads soonest-purged first', async () => {
    // Both in the cycle, no never-read docs; ipo-2's files purge now, ipo-1's on 09-22.
    wire(['ipo-1', 'ipo-2'], ['ipo-1', 'ipo-2'], { 'ipo-1': '2026-09-15T00:00:00Z', 'ipo-2': '2026-09-01T00:00:00Z' });
    const calls: Array<{ id: string; phase?: string }> = [];
    const spawnedBy = phaseAwareMock({ 'ipo-1': { fresh: 0, rereads: 5 }, 'ipo-2': { fresh: 0, rereads: 5 } }, calls);

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(spawnedBy['ipo-2'].rereads).toBe(3);
    expect(spawnedBy['ipo-1']?.rereads ?? 0).toBe(0);
  });

  it('the top-up keeps out-of-window IPOs: a light day spends the rest of the budget on them', async () => {
    wire(['ipo-1'], ['out-1'], { 'ipo-1': '2026-09-15T00:00:00Z', 'out-1': '2026-09-01T00:00:00Z' });
    const calls: Array<{ id: string; phase?: string }> = [];
    const spawnedBy = phaseAwareMock({ 'ipo-1': { fresh: 0, rereads: 0 }, 'out-1': { fresh: 0, rereads: 5 } }, calls);

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(spawnedBy['out-1'].rereads).toBe(3);
    expect(calls.some((c) => c.id === 'out-1' && c.phase === 'fresh')).toBe(false);
  });
});

describe('E-rhp-missing-upcoming: the cycle offers final documents before the rest, in both re-read passes', () => {
  it('visits every current IPO with finalsOnly first, then without it', async () => {
    storedFileStateMock.mockReturnValue({ kind: 'present' });
    const due = (id: string) => ({
      id, companyName: id, slug: id, segment: 'MAINBOARD', status: 'OPEN', openDate: '2026-09-15', closeDate: '2026-09-18',
      documentId: `${id}-rhp`, type: 'RHP', sha256: id.padEnd(64, '0'), recordedVersion: null,
    });
    dbExecuteMock.mockImplementation(async (q: unknown) =>
      JSON.stringify(q).includes('recordedVersion')
        ? { rows: [due('ipo-1'), due('ipo-2')] }
        : { rows: [candidateRow('ipo-1'), candidateRow('ipo-2')] });
    const visits: string[] = [];
    const overdraw: number[] = [];
    processPendingFilingsMock.mockImplementation(async (ipo, deps) => {
      const budget = deps?.spawnBudget as { phase?: string; finalsOnly?: boolean; pairOverdraw?: number } | undefined;
      if (budget?.phase === 'rereads') {
        visits.push(`${ipo.id}:${budget.finalsOnly ? 'final' : 'all'}`);
        overdraw.push(budget.pairOverdraw ?? 0);
      }
      return { ipoId: ipo.id, spawned: 0, failed: 0, skippedBudget: 0, rereadsDeferred: 1 } as never;
    });

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    // The reservation pass, then the top-up pass over the re-read IPOs the fresh pass left.
    const onePass = ['ipo-1:final', 'ipo-2:final', 'ipo-1:all', 'ipo-2:all'];
    expect(visits).toEqual([...onePass, ...onePass]);
    // One reserved slot; a pair may borrow from the cycle's other two, only in the reservation.
    expect(overdraw).toEqual([2, 2, 2, 2, 0, 0, 0, 0]);
  });
});

describe('D177: the cycle re-reads nothing for an IPO closed over 7 days ago', () => {
  it('gives it no visit, neither for a filing nor for an anchor report', async () => {
    storedFileStateMock.mockReturnValue({ kind: 'present' });
    const old = (id: string, type: string) => ({
      id, companyName: id, slug: id, segment: 'MAINBOARD', status: 'LISTED', closeDate: daysAgo(8),
      documentId: `doc-${id}`, type, sha256: id.padEnd(64, '0'), recordedVersion: 'extract_filing.py@2026-09-01', stampable: true,
    });
    dbExecuteMock.mockImplementation(async (query: unknown) =>
      JSON.stringify(query).includes('recordedVersion')
        ? { rows: [old('oldfiling', 'RHP'), old('oldanchor', 'ANCHOR_ALLOCATION_REPORT')] }
        : { rows: [candidateRow('ipo-1')] }
    );
    const visited: string[] = [];
    processPendingFilingsMock.mockImplementation(async (ipo: { id: string }) => {
      visited.push(ipo.id);
      return {
        ipoId: ipo.id, considered: 0, extracted: 0, persisted: 0, failed: 0, skipped: [], spawned: 0, skippedBudget: 0,
        anchorsConsidered: 0, anchorsSpawned: 0, anchorsPersisted: 0, anchorsManualReview: 0, anchorsFailed: 0,
      };
    });

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(visited).not.toContain('oldfiling');
    expect(visited).not.toContain('oldanchor');
  });
});

describe('E-anchor-reports-never-reread: a stored anchor report outside the live window is read again', () => {
  it('offers it after the filing passes, on the anchor budget only, with no filing read', async () => {
    const stale = {
      id: 'anc', companyName: 'Anchor Co', slug: 'anc', segment: 'MAINBOARD', status: 'LISTED',
      openDate: daysAgo(12), closeDate: daysAgo(6), listingDate: daysAgo(3),
      documentId: 'doc-anc', type: 'ANCHOR_ALLOCATION_REPORT', sha256: 'a'.repeat(64),
      recordedVersion: 'extract_filing.py@2026-09-01', stampable: true,
    };
    dbExecuteMock.mockImplementation(async (query: unknown) =>
      JSON.stringify(query).includes('recordedVersion') ? { rows: [stale] } : { rows: [candidateRow('ipo-1')] }
    );
    const calls: Array<{ id: string; filing: number; anchor: number; skip: boolean }> = [];
    processPendingFilingsMock.mockImplementation(async (ipo: { id: string }, deps: any) => {
      calls.push({ id: ipo.id, filing: deps.spawnBudget.remaining, anchor: deps.anchorSpawnBudget.remaining, skip: deps.skipAnchorPass });
      return {
        ipoId: ipo.id, considered: 0, extracted: 0, persisted: 0, failed: 0, skipped: [], spawned: 0, skippedBudget: 0,
        anchorsConsidered: 0, anchorsSpawned: 0, anchorsPersisted: 0, anchorsManualReview: 0, anchorsFailed: 0,
      };
    });

    await runDocumentCycle({ budgetMs: 999_999, extractionBudgetMs: 999_999 });

    expect(calls.at(-1)).toEqual({ id: 'anc', filing: 0, anchor: 1, skip: false });
    expect(calls.filter((c) => c.id === 'anc')).toHaveLength(1);
  });
});
