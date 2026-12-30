/**
 * D48: BaseScraperOrchestrator.run opens a fetch scope (source URL + the time the fetch returned) around every
 * record it processes, so the web/API write gate sees both. Driven through the real run(); persistence edges mocked.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { currentFetchProvenance } from '@ipodhan/shared/write-path';

const upsertIPOMock = vi.fn(async (_repo: unknown, data: any) => `id-${data.companyName}`);
const resolveIpoRowMock = vi.fn();
const consolidatedUpsertIPOMock = vi.fn(async (data: any) => ({ skipped: false, ipoId: `id-${data.companyName}`, isNew: false }));
const recordDocumentSourceHintsMock = vi.fn(async (..._a: unknown[]) => undefined);
const createSubscriptionSnapshotMock = vi.fn(async (..._a: unknown[]) => 'snap-1');
const isIPOLockedMock = vi.fn(async (_id: unknown) => false);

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
    isIPOLocked: (id: unknown) => isIPOLockedMock(id),
    isFieldProtected: vi.fn().mockResolvedValue({ isProtected: false }),
    filterProtectedFields: vi.fn(async (_id: string, _table: string, data: unknown) => ({ filtered: data })),
  }),
  resolveIpoRow: (...args: unknown[]) => resolveIpoRowMock(...args),
}));

const recordScrapedRefusalMock = vi.fn(async (..._a: unknown[]) => undefined);
vi.mock('../../src/services/source-answers.js', () => ({
  recordScrapedRefusal: (...a: unknown[]) => recordScrapedRefusalMock(...a),
}));

vi.mock('../../src/services/data-persister.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/data-persister.js')>()),
  upsertIPO: upsertIPOMock,
  recordDocumentSourceHints: (...a: unknown[]) => recordDocumentSourceHintsMock(...a),
  createSubscriptionSnapshot: (...a: unknown[]) => createSubscriptionSnapshotMock(...a),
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
    consolidatedUpsertIPO: (data: any) => consolidatedUpsertIPOMock(data),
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

const ROWS: Record<string, { id: string; slug: string; status: string } | null> = {
  'Open Mainboard Ltd': { id: 'row-open-mb', slug: 'open-mainboard-ltd', status: 'OPEN' },
  'Open Sme Ltd': { id: 'row-open-sme', slug: 'open-sme-ltd', status: 'OPEN' },
  'Upcoming Ltd': { id: 'row-upcoming', slug: 'upcoming-ltd', status: 'UPCOMING' },
  'Unknown Open Ltd': null, // an OPEN record the data job has not discovered yet
};

async function runOrchestrator(opts: { liveFiguresOnly: boolean; source?: 'NSE' | 'BSE' }) {
  const { BaseScraperOrchestrator } = await import('../../src/base/BaseScraperOrchestrator.js');
  const source = opts.source ?? 'NSE';

  class LiveTestOrchestrator extends BaseScraperOrchestrator<any, any> {
    protected getScraperName() {
      return source;
    }
    protected async scrapeData() {
      return {
        ipos: Object.keys(ROWS).map((companyName) => ({ companyName })),
        subscriptions: Object.keys(ROWS).map((companyName) => ({ ipoCompanyName: companyName, totalSubscription: 3.2 })),
      };
    }
    protected validateIPO(ipo: any) {
      // Every scraped record claims OPEN and carries a verifier URL and a static
      // field, so without the guard each one reaches the write door and the hint writer.
      return {
        success: true,
        data: {
          companyName: ipo.companyName,
          status: 'OPEN',
          segment: ipo.companyName.includes('Sme') ? 'SME' : 'MAINBOARD',
          verifierUrl: 'https://www.nseindia.com/ipo/x',
          issueSize: 999,
        },
      };
    }
    protected validateSubscription(sub: any) {
      return { success: true, data: sub };
    }
  }

  const orchestrator = new LiveTestOrchestrator();
  (orchestrator as any).restrictToStatuses(['OPEN']);
  if (opts.liveFiguresOnly) (orchestrator as any).liveFiguresOnlyMode();
  return orchestrator.run();
}


describe('BaseScraperOrchestrator opens the D48 fetch scope', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isIPOLockedMock.mockImplementation(async () => false);
    resolveIpoRowMock.mockImplementation(async (_repo: unknown, params: any) => ROWS[params.companyName] ?? null);
  });

  for (const [source, host] of [['NSE', 'nseindia.com'], ['BSE', 'bseindia.com']] as const) {
    it(`${source}: every write sees the source URL and a fetch time at or after the run started`, async () => {
      const seen: Array<ReturnType<typeof currentFetchProvenance>> = [];
      consolidatedUpsertIPOMock.mockImplementation(async (data: any) => {
        seen.push(currentFetchProvenance());
        return { skipped: false, ipoId: `id-${data.companyName}`, isNew: false };
      });
      upsertIPOMock.mockImplementation(async (_r: unknown, data: any) => {
        seen.push(currentFetchProvenance());
        return `id-${data.companyName}`;
      });
      const before = Date.now();
      await runOrchestrator({ liveFiguresOnly: false, source });
      expect(seen.length).toBeGreaterThan(0);
      for (const p of seen) {
        expect(p?.sourceUrl).toContain(host);
        expect(new Date(p!.fetchedAt as Date).getTime()).toBeGreaterThanOrEqual(before);
      }
    }, 20000);
  }

  it('hands every saved record, with its IPO id, to the refused-band record (requirement 4.3)', async () => {
    await runOrchestrator({ liveFiguresOnly: false, source: 'BSE' });
    expect(recordScrapedRefusalMock).toHaveBeenCalledWith(expect.anything(), 'id-Open Mainboard Ltd', { companyName: 'Open Mainboard Ltd' });
  }, 20000);

  it('no scope leaks outside the run', () => {
    expect(currentFetchProvenance()).toBeUndefined();
  });
});
