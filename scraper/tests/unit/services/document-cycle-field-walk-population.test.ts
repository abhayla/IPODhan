/**
 * E-fl-plan (prod, 23 Dec 2026): 757 plan rows unclaimed for 2+ slots. PASS 3 walked only PASS 1's DOCUMENT
 * worklist, so a LISTED IPO inside the 10-day live window (and any IPO whose documents were all done) was never
 * asked for its missing fields: the listed cap (2 a wake) and the "documents complete" drop both removed it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const dbExecuteMock = vi.fn();
const dbInsertMock = vi.fn().mockReturnValue({ values: vi.fn().mockResolvedValue(undefined) });

/**
 * The claim. If PASS 3 ever runs, this is the FIRST thing it touches — so
 * "was this called" is the exact observable that separates "refused" from
 * "ran and found nothing".
 */
const claimNextDueFieldMock = vi.fn().mockResolvedValue(null);
const recordOutcomeMock = vi.fn().mockResolvedValue({ written: true });
const releaseClaimUnrecordedMock = vi.fn().mockResolvedValue({ released: true });

vi.mock('@ipodhan/shared', () => ({
  db: {
    execute: (...args: unknown[]) => dbExecuteMock(...args),
    insert: (...args: unknown[]) => dbInsertMock(...args),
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
    claimNextDueField: (...args: unknown[]) => claimNextDueFieldMock(...args),
    recordOutcome: (...args: unknown[]) => recordOutcomeMock(...args),
    releaseClaimUnrecorded: (...args: unknown[]) => releaseClaimUnrecordedMock(...args),
    // Item 5 s4's PASS 2.5 constructs the SAME class from the SAME barrel,
    // so the mock must answer for the generation path too or every test in
    // this file dies at import time rather than on an assertion.
    upsertGeneratedRows: vi.fn().mockResolvedValue({ inserted: 0, updated: 0 }),
  })),
}));


/**
 * The logger is mocked so the SUMMARY PAYLOAD can be inspected directly.
 * That payload is the layer that matters: it is where a counter becomes
 * something a reader can act on. Asserting the walk's return object instead
 * -- one layer below -- is what let the counter-with-no-consumer defect be
 * "fixed" with a proof that could not have failed for the claim.
 */
const loggerInfoMock = vi.fn();
const loggerWarnMock = vi.fn();
vi.mock('../../../src/utils/logger.js', () => {
  const fake = {
    info: (...args: unknown[]) => loggerInfoMock(...args),
    warn: (...args: unknown[]) => loggerWarnMock(...args),
    error: vi.fn(),
    debug: vi.fn(),
  };
  return { default: fake, logger: fake };
});

vi.mock('../../../src/services/data-persister.js', () => ({
  recordBseDiscoveryMetadata: vi.fn().mockResolvedValue(undefined),
  recordDocumentSourceHints: vi.fn().mockResolvedValue(undefined),
  recordDiscoveredLeadManagers: vi.fn().mockResolvedValue(undefined),
}));

/**
 * #727: a partial mock, not a full replacement. Every describe block ABOVE
 * this one (the empty-registry refusal, the eleven-counter summary, the
 * once-per-cycle builders) exercises the REAL `walkFieldPlanForIPO` and
 * depends on it driving `claimNextDueFieldMock` — so the default
 * implementation call-throughs to the real function. Only the new
 * "PASS 3 summary carries dropped-write/exhausted-field identities" describe
 * block below overrides it per-call (`mockImplementationOnce`), to hand the
 * cycle a canned `droppedWrites`/`exhaustedFields` array per IPO without
 * reconstructing a real multi-rank fetcher scenario for each one.
 */
const walkFieldPlanForIPOMock = vi.fn();
vi.mock('../../../src/services/field-plan-walk.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/services/field-plan-walk.js')>();
  walkFieldPlanForIPOMock.mockImplementation(actual.walkFieldPlanForIPO);
  return {
    ...actual,
    walkFieldPlanForIPO: (...args: Parameters<typeof actual.walkFieldPlanForIPO>) =>
      walkFieldPlanForIPOMock(...args),
  };
});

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
  resetRegistrarDocumentHostsCache: () => {},
  loadRegistrarDocumentHosts: async () => new Set<string>(),
}));

vi.mock('../../../src/scheduler/stage-reconciler.js', () => ({
  deriveLifecycleStage: (row: { status: string }) => (row.status === 'UPCOMING' ? 'PRE_OPEN' : row.status),
}));

vi.mock('../../../src/services/document-store.js', () => ({
  hasStoredFile: () => true,
  getStoreDir: () => '.',
  decidePurge: vi.fn(),
  decideIpoPurge: vi.fn(),
  projectPurgeDueAt: () => null,
  storedFileState: () => ({ kind: 'present' }),
  purgeIpoDocuments: vi.fn(),
  getRetentionDays: () => 7,
  getMaxRetentionDays: () => 30,
}));

const FEATURE_FLAGS: {
  ENABLE_FILING_AUTO_PERSIST: boolean;
  ENABLE_UPCOMING_DISCOVERY_RESERVATION: boolean;
  ENABLE_FIELD_PLAN_WALK: boolean;
  ENABLE_VERDICT_WRITER: boolean;
} = {
  ENABLE_FILING_AUTO_PERSIST: false,
  ENABLE_UPCOMING_DISCOVERY_RESERVATION: false,
  ENABLE_FIELD_PLAN_WALK: true,
  ENABLE_VERDICT_WRITER: false,
};
vi.mock('../../../src/config/feature-flags.js', () => ({ FEATURE_FLAGS }));

vi.mock('../../../src/services/step-ledger.js', () => ({
  initStepLedger: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../src/services/step-ledger-recorders.js', () => ({
  recordDocumentRunSteps: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../src/services/filing-auto-persist.js', () => ({
  // Item 45: the re-read selection reads these four (document-cycle.ts selectRereadCandidates).
  EXTRACTABLE_DOC_TYPES: ['PRICE_BAND_AD', 'RHP', 'DRHP', 'PROSPECTUS'],
  rereadSinceFor: () => 'extract_filing.py@2026-10-03',
  versionAtLeast: (recorded: string | null, floor: string) => recorded === floor,
  isVersionRetry: () => false,
  processPendingFilings: vi.fn(),
  buildAutoPersistDeps: vi.fn().mockImplementation(() => ({})),
  DEFAULT_MAX_SPAWNS_PER_CYCLE: 3,
  anchorMaxSpawnsPerCycle: () => 1,
  FILING_EXTRACTION_LOCK_TTL_MS: 45 * 60 * 1000,
  // `document-cycle.ts` imports EXTRACTOR_VERSION from this module (passed to
  // `buildFieldPlanGapKeySource`) — same "supply every real export" failure
  // class as the field-plan-walk-deps mock above.
  EXTRACTOR_VERSION: 'extract_filing.py@2026-09-03',
}));

vi.mock('../../../src/utils/distributed-lock.js', () => ({
  DistributedLock: vi.fn().mockImplementation(() => ({
    acquire: vi.fn().mockResolvedValue({ acquired: true, token: 'tok-1' }),
    release: vi.fn().mockResolvedValue(undefined),
  })),
}));

/**
 * The registry under test. `hasFetchers` is flipped per test so BOTH arms are
 * exercised: an empty registry must refuse, a populated one must proceed —
 * a guard that refuses unconditionally would pass a one-sided test and break
 * the feature.
 */
let hasFetchers = false;
const buildFieldPlanWalkFetchersMock = vi.fn(() => (hasFetchers ? { NSE: async () => ({ outcome: 'NOT_PRINTED' }) } : {}));
const buildFieldPlanWalkOrchestratorMock = vi.fn().mockImplementation(() => ({
  consolidatedUpsertIPO: vi.fn(),
  consolidatedUpsertChildRows: vi.fn(),
}));
// S3b-2: hoisted once per cycle alongside the two builders above (document-cycle.ts) — a
// full-replacement vi.mock needs every export the real module has, or a caller destructuring
// one this mock omits gets `undefined` and throws when it's invoked as a function.
const buildFieldPlanWalkWitnessVerdictWriterMock = vi.fn().mockImplementation(() => vi.fn());
// Round 3: `buildFieldPlanGapKeySource` is a real export of the mocked module
// (#884 round 2 added it) — a full-replacement `vi.mock` must supply every
// export the real module has, or a caller destructuring one this mock omits
// gets `undefined` and throws when it's invoked as a function (same failure
// class the S3b-2 comment above already documents for the witness writer).
const buildFieldPlanGapKeySourceMock = vi.fn().mockImplementation(() => ({
  forIpo: vi.fn().mockResolvedValue({ byField: {} }),
}));
// Item 42 (#1468 round 1 MAJOR-2): the document cycle's answers-only round trigger site.
let holdDepsValue: Record<string, unknown> = {};
const runAnswersOnlyRoundMock = vi.fn().mockResolvedValue({ asked: 0, recorded: 0, stoppedAtDeadline: false, roundStamped: false });
vi.mock('../../../src/services/field-plan-answers-round.js', () => ({
  runAnswersOnlyRound: (...args: unknown[]) => runAnswersOnlyRoundMock(...args),
  buildAnswersRoundStore: () => ({ tag: 'answers-round-store' }),
}));
vi.mock('../../../src/services/field-plan-walk-deps.js', () => ({
  buildFieldPlanWalkFetchers: (...args: unknown[]) => buildFieldPlanWalkFetchersMock(...args),
  buildFieldPlanWalkOrchestrator: (...args: unknown[]) => buildFieldPlanWalkOrchestratorMock(...args),
  buildFieldPlanWalkWitnessVerdictWriter: (...args: unknown[]) => buildFieldPlanWalkWitnessVerdictWriterMock(...args),
  buildFieldPlanWalkReopenDeps: () => ({}),
  buildFieldPlanWalkHoldDeps: () => holdDepsValue,
  buildFieldPlanReceiptDocTypes: () => ({}),
  buildFieldPlanGapKeySource: (...args: unknown[]) => buildFieldPlanGapKeySourceMock(...args),
  fieldPlanWalkHasFetchers: (fetchers?: Record<string, unknown>) =>
    Object.keys(fetchers ?? buildFieldPlanWalkFetchersMock()).length > 0,
}));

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

const { runDocumentCycle } = await import('../../../src/services/document-cycle.js');

beforeEach(() => {
  vi.clearAllMocks();
  hasFetchers = false;
  FEATURE_FLAGS.ENABLE_FIELD_PLAN_WALK = true;
  FEATURE_FLAGS.ENABLE_FILING_AUTO_PERSIST = false;
  FEATURE_FLAGS.ENABLE_VERDICT_WRITER = false;
  holdDepsValue = {};
  claimNextDueFieldMock.mockResolvedValue(null);
  dbExecuteMock.mockResolvedValue({ rows: [candidateRow('ipo-1'), candidateRow('ipo-2')] });
});

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
const listed = (id: string, n: number) => ({ ...candidateRow(id, 'LISTED'), listing_date: daysAgo(n) });

/** A Wednesday, so the weekend calendar gate is off. */
const WEDNESDAY = new Date('2026-12-23T06:00:00Z');
const SUNDAY = new Date('2026-12-27T06:00:00Z');

let windowRows: Array<Record<string, unknown>> = [];
let windowThrows = false;
const walkedIds = () => walkFieldPlanForIPOMock.mock.calls.map((c) => c[0]);
const run = (gateNow: Date = WEDNESDAY) =>
  runDocumentCycle({ wakeBudgetMs: 30 * 60 * 1000, gateNow, holidayLookup: async () => false as never });

describe('PASS 3 walks every live-window IPO, not only the document worklist', () => {
  beforeEach(() => {
    hasFetchers = true;
    windowThrows = false;
    process.env.DOCUMENT_CYCLE_LISTED_CAP = '0';
    walkFieldPlanForIPOMock.mockResolvedValue({
      fieldsAttempted: 0, fieldsSupplied: 0, fieldsExhausted: 0, fieldsCheckFailed: 0, fieldsNotAvailableYet: 0,
      fieldsProvisional: 0, fieldsWriteSkipped: 0, fieldsSkippedProtected: 0, outcomesRefused: 0, outcomesFailed: 0,
      droppedWrites: [], exhaustedFields: [], receiptReopened: [],
    });
    const documentRows = [candidateRow('open-1'), listed('listed-recent', 3)];
    windowRows = [candidateRow('open-1'), listed('listed-recent', 3), listed('listed-old', 40)];
    dbExecuteMock.mockImplementation(async (query: unknown) => {
      if (JSON.stringify(query).includes('field-walk-window')) {
        if (windowThrows) throw new Error('window read failed');
        return { rows: windowRows };
      }
      return { rows: documentRows };
    });
  });
  afterEach(() => {
    delete process.env.DOCUMENT_CYCLE_LISTED_CAP;
  });

  it('asks a recently listed IPO the document worklist left out, after the worklist, and each IPO once', async () => {
    await run();
    expect(walkedIds()).toEqual(['open-1', 'listed-recent']);
  });

  it('does not walk a listed IPO past the live window', async () => {
    await run();
    expect(walkedIds()).not.toContain('listed-old');
  });

  it('keeps the calendar gate: no listed IPO is walked on a Sunday', async () => {
    await run(SUNDAY);
    expect(walkedIds()).toEqual(['open-1']);
  });

  it('a failed window read is not fatal: the worklist is still walked', async () => {
    windowThrows = true;
    await run();
    expect(walkedIds()).toEqual(['open-1']);
  });
});
