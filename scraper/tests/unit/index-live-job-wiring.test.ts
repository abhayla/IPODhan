import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ipoStatusEnumMock } from '../helpers/schema-mock.js';

/**
 * IPODhan item 7, slice S1 (spec docs/design/data-sourcing-pull-model.md
 * section 2.1 job table and "The two locks", OD-27, OD-28).
 *
 * OD-27: "The live figures job should have its own lock. ... The data job must
 * never block the live figures." OD-28: subscription and the demand graph only
 * while bidding is on. OD-28's grey-market premium half is superseded by OD-172
 * (SEBI PR No. 76/2026): the live job fetches no GMP at any hour.
 *
 * These drive the REAL main() and the REAL due-step-cycle predicates on a fake
 * clock (only Date is faked), so a regression in either the wiring or the
 * window arithmetic turns them red.
 */

const baseScraperResult = {
  success: true,
  iposProcessed: 0,
  iposInserted: 0,
  iposUpdated: 0,
  iposFailed: 0,
  iposSkipped: 0,
  subscriptionsCreated: 0,
  subscriptionsSkipped: 0,
  fieldsProtected: 0,
  errors: [] as string[],
};

const runNSEScraperMock = vi.fn().mockResolvedValue({ ...baseScraperResult, smeCount: 0, mainboardCount: 0 });
const runBSEScraperMock = vi.fn().mockResolvedValue({ ...baseScraperResult, iposMerged: 0, smeCount: 0, mainboardCount: 0 });
const runMoneycontrolScraperMock = vi.fn().mockResolvedValue({ ...baseScraperResult, smeCount: 0, mainboardCount: 0 });
const runChittorgarhScraperMock = vi.fn().mockResolvedValue({ ...baseScraperResult, smeCount: 0, mainboardCount: 0 });
const runIPOAlertsFallbackMock = vi.fn().mockResolvedValue({ ...baseScraperResult, rateLimitUsed: 0, rateLimitRemaining: 100, triggerReason: 'manual' });
const runDemandBackfillMock = vi.fn().mockResolvedValue(undefined);
const updateListingPerformanceMock = vi.fn().mockResolvedValue({ totalListedIPOs: 0, existingRecords: 0, newRecordsCreated: 0, recordsUpdated: 0, failures: 0, duration: 1, timestamp: new Date(0).toISOString() });
const shouldRunListingPerformanceUpdateMock = vi.fn().mockReturnValue(false);
const dbReturningMock = vi.fn().mockResolvedValue([]);
const jobRows: Array<Record<string, unknown>> = [];
// The count query is answered by WHICH statuses it asks for, so a test can say
// "no OPEN IPO, but one UPCOMING" - the Saturday-evening case that used to
// trigger the (retired, OD-172) GMP fetch.
let openCount = 0;
let upcomingCount = 0;
const dbCountRowsMock = vi.fn().mockImplementation(async (where: { values?: string[] }) => {
  const values = where?.values ?? [];
  let c = 0;
  if (values.includes('OPEN')) c += openCount;
  if (values.includes('UPCOMING')) c += upcomingCount;
  return [{ c }];
});

const shouldRunOnCatchUpCadenceMock = vi.fn().mockResolvedValue(false);
const isCatchUpCadenceDueMock = vi.fn().mockResolvedValue(false);
const markCatchUpCadenceRanMock = vi.fn().mockResolvedValue(undefined);

const lockAcquireMock = vi.fn().mockResolvedValue({ acquired: true, token: 'tok-1' });
const lockReleaseMock = vi.fn().mockResolvedValue(true);
const lockExtendMock = vi.fn().mockResolvedValue(true);

// Round-4 MEDIUM/LOW: stable mock refs (not a fresh object per `getRedisClient()`
// call) so tests can assert on `redis.set` calls (the discovery cadence stamp)
// across the whole `main()` run.
const redisGetMock = vi.fn().mockResolvedValue(null);
const redisSetMock = vi.fn().mockResolvedValue('OK');

// OD-176: the final-subscription pass has its own unit suite; here only its wiring is judged.
const finalPassMock = vi.fn().mockResolvedValue({ items: [], errors: [] as string[] });
vi.mock('../../src/scheduler/final-subscription-pass.js', () => ({
  runFinalSubscriptionPass: finalPassMock,
  buildFinalSubscriptionPassDeps: vi.fn().mockReturnValue({}),
  isSubscriptionWriteProtected: vi.fn().mockResolvedValue(false),
}));
const runLiveDatesStepMock = vi.fn().mockResolvedValue({ success: true, errors: [] as string[] });
const runBseCircularStepMock = vi.fn().mockResolvedValue({ success: true, errors: [] as string[] });
vi.mock('../../src/scheduler/live-dates-wiring.js', () => ({ runLiveDatesStep: runLiveDatesStepMock, runBseCircularStep: runBseCircularStepMock }));
vi.mock('../../src/scrapers/nse-scraper-orchestrator-v2.js', () => ({ runNSEScraper: runNSEScraperMock }));
vi.mock('../../src/scrapers/bse-scraper-orchestrator-v2.js', () => ({ runBSEScraper: runBSEScraperMock }));
vi.mock('../../src/scrapers/moneycontrol-orchestrator-v2.js', () => ({ runMoneycontrolScraper: runMoneycontrolScraperMock }));
vi.mock('../../src/scrapers/chittorgarh-orchestrator-v2.js', () => ({ runChittorgarhScraper: runChittorgarhScraperMock }));
vi.mock('../../src/scrapers/ipo-alerts-fallback-orchestrator-v2.js', () => ({ runIPOAlertsFallback: runIPOAlertsFallbackMock }));
vi.mock('../../src/scripts/backfill-demand-graph.js', () => ({ runDemandBackfill: runDemandBackfillMock }));
vi.mock('../../src/scrapers/listing-performance-updater.js', () => ({ updateListingPerformance: updateListingPerformanceMock }));
vi.mock('../../src/scheduler/listing-performance-cadence.js', () => ({ shouldRunListingPerformanceUpdate: shouldRunListingPerformanceUpdateMock }));
vi.mock('../../src/scheduler/jobs/registrar-health-check-job.js', () => ({
  runRegistrarHealthCheck: vi.fn().mockResolvedValue({ checked: 0, healthy: 0, newlyDead: [], stillDead: [] }),
}));
vi.mock('../../src/scheduler/registrar-health-check-cadence.js', () => ({
  shouldRunRegistrarHealthCheck: vi.fn().mockReturnValue(false),
}));
vi.mock('../../src/services/registrar-reresolve.js', () => ({
  reresolveRegistrarIds: vi.fn().mockResolvedValue({ candidates: 0, matched: 0, written: 0, unmatchedNames: [] }),
}));
vi.mock('../../src/scheduler/jobs/duplicate-sweep-job.js', () => ({
  runDuplicateSweepJob: vi.fn().mockResolvedValue({ totalIpos: 0, clusters: 0, dupClusters: [], applied: false }),
}));
const runStageReconcilerJobMock = vi.fn().mockResolvedValue({ totalIpos: 0, iposWithDueFetches: 0, dueByKind: {}, byStage: {} });
vi.mock('../../src/scheduler/jobs/stage-reconciler-job.js', () => ({
  runStageReconcilerJob: runStageReconcilerJobMock,
}));
const runPrimaryDocBackfillMock = vi.fn().mockResolvedValue(undefined);
vi.mock('../../src/scripts/backfill-primary-source-documents.js', () => ({
  runPrimaryDocBackfill: runPrimaryDocBackfillMock,
}));
const runClosedIpoJobMock = vi.fn();
vi.mock('../../src/scheduler/closed-ipo-job.js', () => ({
  runClosedIpoJob: runClosedIpoJobMock,
  isClosedIpoJobDue: vi.fn().mockReturnValue(true),
  CLOSED_IPO_JOB_SLOT_IST_MINUTES: 22 * 60,
}));
const walkFieldPlanForIPOMock = vi.fn();
vi.mock('../../src/services/field-plan-walk.js', () => ({ walkFieldPlanForIPO: walkFieldPlanForIPOMock }));
vi.mock('../../src/scheduler/catch-up-cadence.js', () => ({
  shouldRunOnCatchUpCadence: shouldRunOnCatchUpCadenceMock,
  isCatchUpCadenceDue: isCatchUpCadenceDueMock,
  markCatchUpCadenceRan: markCatchUpCadenceRanMock,
}));
vi.mock('../../src/utils/distributed-lock.js', () => ({
  DistributedLock: vi.fn().mockImplementation(() => ({
    acquire: lockAcquireMock,
    release: lockReleaseMock,
    extendLock: lockExtendMock,
  })),
}));
vi.mock('../../src/services/freshness-monitor.js', () => ({ evaluateFreshness: vi.fn().mockResolvedValue([]) }));
vi.mock('../../src/services/deploy-drift-monitor.js', () => ({
  checkDeployDrift: vi.fn().mockResolvedValue([]),
  getMainShaFromOrigin: vi.fn(),
  getServedShaForSlot: vi.fn(),
}));
vi.mock('../../src/services/cross-source-disagreement-monitor.js', () => ({
  checkCrossSourceDisagreements: vi.fn().mockResolvedValue({ openIpoCount: 0, disagreements: [], highValueCount: 0, otherCount: 0 }),
}));
vi.mock('@ipodhan/shared', () => ({
  db: {
    insert: () => ({ values: (v: Record<string, unknown>) => ({ returning: async () => { jobRows.push({ ...v }); return [{ id: 'run-1' }]; } }) }),
    update: () => ({ set: (v: Record<string, unknown>) => ({ where: async () => { Object.assign(jobRows[jobRows.length - 1], v); } }) }),
    delete: () => ({ where: () => ({ returning: dbReturningMock }) }),
    select: () => ({ from: () => ({ where: dbCountRowsMock }) }),
  },
  getRedisClient: () => ({ get: redisGetMock, set: redisSetMock }),
  ScraperLogRepository: vi.fn().mockImplementation(() => ({})),
  SubscriptionRepository: vi.fn().mockImplementation(() => ({})),
  FieldSourcesRepository: vi.fn().mockImplementation(() => ({})),
  createFieldProtectionService: vi.fn().mockReturnValue({}),
}));
vi.mock('@ipodhan/shared/db/schema', () => ({
  scraperLogs: { createdAt: 'created_at' },
  lockedWriteAttempts: {},
  scraperSteps: {},
  ipos: { status: 'status' },
  ipoStatusEnum: ipoStatusEnumMock,
}));
vi.mock('drizzle-orm', () => ({
  lt: vi.fn(),
  eq: vi.fn(),
  inArray: vi.fn((col: unknown, values: unknown) => ({ col, values })),
  count: vi.fn(() => 'count()'),
}));


/** Build a UTC Date from explicit IST wall-clock fields (UTC = IST - 5:30). */
function istDate(year: number, month: number, day: number, hour: number, minute: number): Date {
  return new Date(Date.UTC(year, month - 1, day, hour, minute) - (5 * 60 + 30) * 60_000);
}
// 2026-09-03 is a Thursday, 2026-09-05 a Saturday.
const THURSDAY_1400_IST = istDate(2026, 9, 3, 14, 0);
const THURSDAY_1800_IST = istDate(2026, 9, 3, 18, 0);
const THURSDAY_2100_IST = istDate(2026, 9, 3, 21, 0);
const SATURDAY_2200_IST = istDate(2026, 9, 5, 22, 0);
const SATURDAY_1830_IST = istDate(2026, 9, 5, 18, 30);

describe('item 7 S1 - the live-figures job runs under its own scraper:live lock', () => {
  const originalArgv = process.argv;
  const originalEnv = { ...process.env };
  let exitSpy: ReturnType<typeof vi.spyOn>;

  const runWith = async (args: string[], now: Date) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    process.argv = [...originalArgv.slice(0, 2), ...args];
    const mod = await import('../../src/index.js');
    await mod.main();
    return mod;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    jobRows.length = 0;
    process.env.ADMIN_API_TOKEN = 'test-admin-token';
    process.env.ENABLE_DUE_STEP_SCHEDULER = 'true';
    process.env.ENABLE_FINAL_SUBSCRIPTION_PASS = 'true';
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: {} }) }));
    openCount = 0;
    upcomingCount = 0;
    lockAcquireMock.mockReset().mockResolvedValue({ acquired: true, token: 'tok-1' });
    lockReleaseMock.mockReset().mockResolvedValue(true);
    lockExtendMock.mockReset().mockResolvedValue(true);
    shouldRunOnCatchUpCadenceMock.mockResolvedValue(false);
    isCatchUpCadenceDueMock.mockResolvedValue(false);
    // Discovery "ran just now", so a data run never reaches NSE/BSE discovery
    // and every NSE/BSE call a test sees is a live-figures call.
    redisGetMock.mockReset().mockImplementation(async () => new Date().toISOString());
    redisSetMock.mockReset().mockResolvedValue('OK');
  });

  afterEach(() => {
    vi.useRealTimers();
    process.argv = originalArgv;
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
    exitSpy.mockRestore();
    vi.resetModules();
  });

  it('OD-27: with scraper:cycle HELD by a running data job, a live run still takes scraper:live and reads subscription', async () => {
    // The data job holds the heavy lock; any acquire of it fails.
    lockAcquireMock.mockImplementation(async (resource: string) =>
      resource === 'scraper:cycle' ? { acquired: false } : { acquired: true, token: 'live-tok' });
    openCount = 1;
    const { LIVE_LOCK_TTL_MS } = await runWith(['--source=all', '--job=live'], THURSDAY_1400_IST);

    expect(lockAcquireMock).toHaveBeenCalledWith('scraper:live', { ttl: LIVE_LOCK_TTL_MS });
    // It never even asks for the heavy lock - asking would make it depend on it.
    expect(lockAcquireMock).not.toHaveBeenCalledWith('scraper:cycle', expect.anything());
    expect(runNSEScraperMock).toHaveBeenCalledWith({ allowedStatuses: ['OPEN'], liveFiguresOnly: true });
    expect(runLiveDatesStepMock).toHaveBeenCalledTimes(1);
    expect(runBseCircularStepMock).toHaveBeenCalledTimes(1);
    expect(lockReleaseMock).toHaveBeenCalledWith('scraper:live', 'live-tok');
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('OD-172: an UPCOMING IPO at 22:00 IST on a Saturday no longer wakes any live fetch (GMP retired)', async () => {
    upcomingCount = 1;
    await runWith(['--source=all', '--job=live'], SATURDAY_2200_IST);

    // The retired GMP step was the only live step an UPCOMING-only IPO could
    // trigger: no scraper runs, no network call is made, and the job never
    // even counts UPCOMING IPOs any more.
    expect(runNSEScraperMock).not.toHaveBeenCalled();
    expect(runBSEScraperMock).not.toHaveBeenCalled();
    expect(runChittorgarhScraperMock).not.toHaveBeenCalled();
    expect(runDemandBackfillMock).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    const askedStatuses = dbCountRowsMock.mock.calls.flatMap(
      ([where]) => (where as { values?: string[] } | undefined)?.values ?? []
    );
    expect(askedStatuses).not.toContain('UPCOMING');
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('OD-172: the live job source no longer references the GMP scraper at all', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const src = readFileSync(fileURLToPath(new URL('../../src/index.ts', import.meta.url)), 'utf-8');
    expect(src).not.toMatch(/runInvestorgainGMPScraper|investorgain-gmp/i);
    expect(src).not.toMatch(/live:GMP/);
  });

  it('a live wake with no IPO UPCOMING or OPEN exits 0 with no live call', async () => {
    await runWith(['--source=all', '--job=live'], SATURDAY_2200_IST);
    expect(runNSEScraperMock).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('OD-176: outside bidding hours the live wake runs the final-subscription pass; inside bidding hours it does not', async () => {
    await runWith(['--source=all', '--job=live'], THURSDAY_2100_IST);
    expect(finalPassMock).toHaveBeenCalledTimes(1);
    finalPassMock.mockClear();
    openCount = 1;
    await runWith(['--source=all', '--job=live'], THURSDAY_1400_IST);
    expect(finalPassMock).not.toHaveBeenCalled();
  });

  it('OD-176: with ENABLE_FINAL_SUBSCRIPTION_PASS off the live wake never runs the pass', async () => {
    process.env.ENABLE_FINAL_SUBSCRIPTION_PASS = 'false';
    await runWith(['--source=all', '--job=live'], THURSDAY_2100_IST);
    expect(finalPassMock).not.toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('OD-176: a failing final-subscription pass fails the live job with its named error', async () => {
    finalPassMock.mockResolvedValueOnce({ items: [], errors: ['final-subscription Encube Ethicals Ltd (ipo-encube): boom'] });
    await runWith(['--source=all', '--job=live'], THURSDAY_2100_IST);
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('OD-28: subscription and the demand graph do NOT run outside bidding hours, even with an IPO OPEN', async () => {
    openCount = 2;
    await runWith(['--source=all', '--job=live'], THURSDAY_2100_IST);

    expect(runNSEScraperMock).not.toHaveBeenCalled();
    expect(runBSEScraperMock).not.toHaveBeenCalled();
    expect(runDemandBackfillMock).not.toHaveBeenCalled();
  });

  it('spec 2.1: subscription and the demand graph run at 18:00 IST (inside 10:00 to the 19:30 scan) with an IPO OPEN', async () => {
    openCount = 1;
    await runWith(['--source=all', '--job=live'], THURSDAY_1800_IST);

    // Round 1: subscription-only mode — the live job never reaches the ipos write door.
    expect(runNSEScraperMock).toHaveBeenCalledWith({ allowedStatuses: ['OPEN'], liveFiguresOnly: true });
    expect(runBSEScraperMock).toHaveBeenCalledWith({ allowedStatuses: ['OPEN'], liveFiguresOnly: true });
    expect(runDemandBackfillMock).toHaveBeenCalledWith({ execute: true });
  });

  it('spec 2.1: an IPO OPEN over a weekend still gets subscription at 18:30 IST on a Saturday (no weekday filter)', async () => {
    openCount = 1;
    await runWith(['--source=all', '--job=live'], SATURDAY_1830_IST);

    expect(runNSEScraperMock).toHaveBeenCalledWith({ allowedStatuses: ['OPEN'], liveFiguresOnly: true });
    expect(runBSEScraperMock).toHaveBeenCalledWith({ allowedStatuses: ['OPEN'], liveFiguresOnly: true });
  });

  it('D297: the close-day wake of the 19:30 slot (19:35 on prod) is a live scan, not the final pass', async () => {
    openCount = 1;
    await runWith(['--source=all', '--job=live'], new Date('2026-09-03T19:35:00+05:30'));

    expect(runNSEScraperMock).toHaveBeenCalledWith({ allowedStatuses: ['OPEN'], liveFiguresOnly: true });
    expect(runDemandBackfillMock).toHaveBeenCalledWith({ execute: true });
    expect(finalPassMock).not.toHaveBeenCalled();
  });

  it('D297: at 19:00 with no IPO open, no subscription or demand graph call is made', async () => {
    openCount = 0;
    await runWith(['--source=all', '--job=live'], new Date('2026-09-03T19:00:00+05:30'));

    expect(runNSEScraperMock).not.toHaveBeenCalled();
    expect(runBSEScraperMock).not.toHaveBeenCalled();
    expect(runDemandBackfillMock).not.toHaveBeenCalled();
  });

  it('round 1: a HUNG live fetch cannot hold scraper:live past the 4-minute bound — the deadline releases the lock and exits 1', async () => {
    lockAcquireMock.mockResolvedValue({ acquired: true, token: 'live-tok' });
    openCount = 1;
    runNSEScraperMock.mockImplementationOnce(() => new Promise(() => {})); // never settles
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(THURSDAY_1400_IST);
    process.argv = [...originalArgv.slice(0, 2), '--source=all', '--job=live'];
    const mod = await import('../../src/index.js');
    const running = mod.main();

    await vi.advanceTimersByTimeAsync(mod.LIVE_JOB_DEADLINE_MS - 1000);
    expect(lockReleaseMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    await running;

    expect(mod.LIVE_JOB_DEADLINE_MS).toBeLessThan(mod.LIVE_LOCK_TTL_MS);
    expect(lockReleaseMock).toHaveBeenCalledWith('scraper:live', 'live-tok');
    // The lock is never renewed, so a hung process cannot keep it past its TTL.
    expect(lockExtendMock).not.toHaveBeenCalled();
    // Nothing new started after the deadline (BSE, demand graph).
    expect(runBSEScraperMock).not.toHaveBeenCalled();
    expect(runDemandBackfillMock).not.toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('a live wake whose own lock is held (the previous live run is stuck) skips and exits 0', async () => {
    lockAcquireMock.mockResolvedValue({ acquired: false });
    openCount = 1;
    await runWith(['--source=all', '--job=live'], THURSDAY_1400_IST);

    expect(runNSEScraperMock).not.toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(jobRows).toMatchObject([{ step: 'job:live', status: 'skipped', reason: 'scraper:live held' }]);
  });

  it('the live job never calls document, field-plan, closed-IPO or post-step code', async () => {
    openCount = 1;
    upcomingCount = 1;
    await runWith(['--source=all', '--job=live'], THURSDAY_1400_IST);

    expect(runPrimaryDocBackfillMock).not.toHaveBeenCalled();
    expect(walkFieldPlanForIPOMock).not.toHaveBeenCalled();
    expect(runClosedIpoJobMock).not.toHaveBeenCalled();
    expect(runStageReconcilerJobMock).not.toHaveBeenCalled();
    expect(runChittorgarhScraperMock).not.toHaveBeenCalled();
    expect(runIPOAlertsFallbackMock).not.toHaveBeenCalled();
  });

  it('the data job no longer calls the live fetchers, even in bidding hours with an IPO OPEN', async () => {
    openCount = 3;
    upcomingCount = 2;
    await runWith(['--source=all', '--job=data'], THURSDAY_1400_IST);

    expect(lockAcquireMock).toHaveBeenCalledWith('scraper:cycle', expect.anything());
    expect(lockAcquireMock).not.toHaveBeenCalledWith('scraper:live', expect.anything());
    expect(runDemandBackfillMock).not.toHaveBeenCalled();
    for (const mock of [runNSEScraperMock, runBSEScraperMock]) {
      for (const call of mock.mock.calls) {
        expect((call[0] as { liveFiguresOnly?: boolean } | undefined)?.liveFiguresOnly).not.toBe(true);
        expect(call[0]).not.toEqual({ allowedStatuses: ['OPEN'] });
      }
    }
  });

  it("no --job flag means the data job (today's cron line keeps working)", async () => {
    openCount = 3;
    await runWith(['--source=all'], THURSDAY_1400_IST);

    expect(lockAcquireMock).toHaveBeenCalledWith('scraper:cycle', expect.anything());
    expect(lockAcquireMock).not.toHaveBeenCalledWith('scraper:live', expect.anything());
  });

  it('an unknown --job value is refused with exit 1 and runs nothing', async () => {
    upcomingCount = 1;
    await runWith(['--source=all', '--job=bogus'], THURSDAY_1400_IST);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(lockAcquireMock).not.toHaveBeenCalled();
  });

  it('with ENABLE_DUE_STEP_SCHEDULER off, --job=live does nothing (the legacy path still owns every source)', async () => {
    delete process.env.ENABLE_DUE_STEP_SCHEDULER;
    upcomingCount = 1;
    await runWith(['--source=all', '--job=live'], THURSDAY_1400_IST);

    expect(lockAcquireMock).not.toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(jobRows).toMatchObject([{ step: 'job:live', status: 'skipped', reason: 'switched off (ENABLE_DUE_STEP_SCHEDULER)' }]);
  });

  it('SIGTERM during a live run releases scraper:live with its own token', async () => {
    lockAcquireMock.mockResolvedValue({ acquired: true, token: 'live-tok' });
    openCount = 1;
    let nseStarted!: () => void;
    const started = new Promise<void>((resolve) => { nseStarted = resolve; });
    runNSEScraperMock.mockImplementationOnce(() => { nseStarted(); return new Promise(() => {}); }); // in flight
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(THURSDAY_1400_IST);
    process.argv = [...originalArgv.slice(0, 2), '--source=all', '--job=live'];
    const mod = await import('../../src/index.js');
    void mod.main();
    await started;
    lockReleaseMock.mockClear();

    process.emit('SIGTERM' as NodeJS.Signals);
    await new Promise((resolve) => setImmediate(resolve));

    expect(lockReleaseMock).toHaveBeenCalledWith('scraper:live', 'live-tok');
  });
});
