/**
 * OD-187 (tracker B5): `allowCreatingStatuses` lets a run create brand-new rows of a chosen status while
 * `restrictToStatuses([])` still skips every EXISTING row, so the daily reconcile can add the closed IPOs the
 * database has never seen without touching one it already holds. Same harness as the allowedStatuses gate test.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const upsertIPOMock = vi.fn(async (_repo: unknown, data: any) => `id-${data.companyName}`);
const resolveIpoRowMock = vi.fn();

vi.mock('@ipodhan/shared', () => ({
  db: {},
  getRedisClient: () => ({}),
  IPORepository: vi.fn().mockImplementation(() => ({})),
  SubscriptionRepository: vi.fn().mockImplementation(() => ({})),
  ScraperLogRepository: vi.fn().mockImplementation(() => ({
    create: vi.fn().mockResolvedValue({}),
    getRecentLogs: vi.fn().mockResolvedValue([]),
  })),
  FieldSourcesRepository: vi.fn().mockImplementation(() => ({})),
  DataConflictsRepository: vi.fn().mockImplementation(() => ({})),
  createFieldProtectionService: vi.fn().mockReturnValue({
    isIPOLocked: vi.fn().mockResolvedValue(false),
    filterProtectedFields: vi.fn(async (_id: string, _table: string, data: unknown) => ({ filtered: data })),
  }),
  resolveIpoRow: (...args: unknown[]) => resolveIpoRowMock(...args),
}));

vi.mock('../../src/services/data-persister.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/data-persister.js')>()),
  upsertIPO: upsertIPOMock,
  createSubscriptionSnapshot: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../src/scheduler/cache-invalidator.js', () => ({
  CacheInvalidator: vi.fn().mockImplementation(() => ({
    invalidateAfterScrape: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock('../../src/services/scraper-metrics-tracker.js', () => ({
  ScraperMetricsTracker: vi.fn().mockImplementation(() => ({
    recordSuccess: vi.fn().mockResolvedValue(undefined),
    recordFailure: vi.fn().mockResolvedValue(undefined),
    shouldSendAlert: vi.fn().mockResolvedValue({ sendAlert: false, reason: null }),
    getMetrics: vi.fn().mockResolvedValue({ success: 0, failure: 0, rate: 100 }),
    getConsecutiveFailures: vi.fn().mockResolvedValue(0),
    markAlertSent: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock('../../src/services/alerting-service.js', () => ({
  AlertingService: vi.fn().mockImplementation(() => ({
    getRecentErrors: vi.fn().mockReturnValue([]),
    sendAlert: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock('../../src/services/data-consolidation-orchestrator.js', () => ({
  DataConsolidationOrchestrator: vi.fn().mockImplementation(() => ({
    consolidatedUpsertIPO: vi.fn(),
  })),
}));

vi.mock('../../src/services/scraper-failure-tracker.js', () => ({
  scraperFailureTracker: { recordSuccess: vi.fn(), recordFailure: vi.fn() },
}));

vi.mock('../../src/services/selector-degradation-monitor.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/selector-degradation-monitor.js')>();
  return {
    ...actual,
    evaluateAndRecordDegradation: vi.fn().mockResolvedValue({ coldStart: true, degraded: false, reasons: [] }),
  };
});

const ROWS: Record<string, { id: string; status: string | null; incoming: string } | null> = {
  'Stored Closed Ltd': { id: 'row-closed', status: 'CLOSED', incoming: 'CLOSED' },
  'Stored Open Ltd': { id: 'row-open', status: 'OPEN', incoming: 'OPEN' },
  'New Closed Ltd': null,
  'New Upcoming Ltd': null,
};
const INCOMING: Record<string, string> = { 'Stored Closed Ltd': 'CLOSED', 'Stored Open Ltd': 'OPEN', 'New Closed Ltd': 'CLOSED', 'New Upcoming Ltd': 'UPCOMING' };

async function run(configure: (o: any) => void) {
  const { BaseScraperOrchestrator } = await import('../../src/base/BaseScraperOrchestrator.js');
  class TestOrchestrator extends BaseScraperOrchestrator<any> {
    protected getScraperName() { return 'CHITTORGARH' as const; }
    protected async scrapeData() { return { ipos: Object.keys(ROWS).map((companyName) => ({ companyName })), subscriptions: [] }; }
    protected validateIPO(ipo: any) { return { success: true, data: { companyName: ipo.companyName, status: INCOMING[ipo.companyName] } }; }
  }
  const orchestrator = new TestOrchestrator();
  configure(orchestrator);
  return orchestrator.run();
}

describe('BaseScraperOrchestrator — createMissingStatuses', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolveIpoRowMock.mockImplementation(async (_repo: unknown, params: any) => ROWS[params.companyName] ?? null);
  });

  it('allowed [] + create [CLOSED]: only the never-seen CLOSED company reaches the write door', async () => {
    await run((o) => o.restrictToStatuses([]).allowCreatingStatuses(['CLOSED']));
    expect(upsertIPOMock.mock.calls.map((c) => (c[1] as any).companyName)).toEqual(['New Closed Ltd']);
  });

  it('without allowCreatingStatuses the same run writes nothing (today\'s behaviour)', async () => {
    await run((o) => o.restrictToStatuses([]));
    expect(upsertIPOMock).not.toHaveBeenCalled();
  });

  it('allowed [UPCOMING, OPEN] + create [CLOSED]: existing OPEN processed, existing CLOSED skipped, new UPCOMING and new CLOSED created', async () => {
    await run((o) => o.restrictToStatuses(['UPCOMING', 'OPEN']).allowCreatingStatuses(['CLOSED']));
    expect(upsertIPOMock.mock.calls.map((c) => (c[1] as any).companyName).sort()).toEqual(['New Closed Ltd', 'New Upcoming Ltd', 'Stored Open Ltd']);
  });
});
