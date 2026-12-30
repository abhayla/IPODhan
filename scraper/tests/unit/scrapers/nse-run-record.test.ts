/**
 * Row E-nse-host-redirect: the NSE run record. A failed read, or no rows after a
 * run that had some, is recorded as FAILURE with the existing alert, never SUCCESS.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const create = vi.fn().mockResolvedValue({});
const getRecentLogs = vi.fn().mockResolvedValue([]);
const sendAlert = vi.fn().mockResolvedValue(undefined);
const upsertIPO = vi.fn(async () => 'id-1');
const scrapeNSEIPOs = vi.fn();

vi.mock('@ipodhan/shared', () => ({
  db: {},
  getRedisClient: () => ({}),
  IPORepository: vi.fn().mockImplementation(() => ({})),
  SubscriptionRepository: vi.fn().mockImplementation(() => ({})),
  ScraperLogRepository: vi.fn().mockImplementation(() => ({ create, getRecentLogs })),
  FieldSourcesRepository: vi.fn().mockImplementation(() => ({})),
  DataConflictsRepository: vi.fn().mockImplementation(() => ({})),
  createFieldProtectionService: vi.fn().mockReturnValue({ isIPOLocked: vi.fn().mockResolvedValue(false) }),
  resolveIpoRow: vi.fn().mockResolvedValue(null),
}));
vi.mock('../../../src/scrapers/nse-scraper.js', () => ({ scrapeNSEIPOs: () => scrapeNSEIPOs() }));
vi.mock('../../../src/services/data-persister.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/services/data-persister.js')>()),
  upsertIPO,
}));
vi.mock('../../../src/scheduler/cache-invalidator.js', () => ({
  CacheInvalidator: vi.fn().mockImplementation(() => ({ invalidateAfterScrape: vi.fn() })),
}));
vi.mock('../../../src/services/scraper-metrics-tracker.js', () => ({
  ScraperMetricsTracker: vi.fn().mockImplementation(() => ({
    recordSuccess: vi.fn(),
    recordFailure: vi.fn(),
    recordZeroYieldCycle: vi.fn().mockResolvedValue(0),
    shouldSendAlert: vi.fn().mockResolvedValue({ sendAlert: true, reason: 'read failed' }),
    getMetrics: vi.fn().mockResolvedValue({ rate: 50 }),
    getConsecutiveFailures: vi.fn().mockResolvedValue(1),
    markAlertSent: vi.fn(),
  })),
}));
vi.mock('../../../src/services/alerting-service.js', () => ({
  AlertingService: vi.fn().mockImplementation(() => ({ getRecentErrors: vi.fn().mockReturnValue([]), sendAlert })),
}));

const { NSEScraperOrchestratorV2 } = await import('../../../src/scrapers/nse-scraper-orchestrator-v2.js');

const run = () => new NSEScraperOrchestratorV2().run();
const logged = () => create.mock.calls.at(-1)![0];

beforeEach(() => vi.clearAllMocks());

describe('NSE run record', () => {
  it('a failed list read is FAILURE with the alert', async () => {
    scrapeNSEIPOs.mockResolvedValue({ ipos: [], subscriptions: [], readFailures: ['NSE API returned non-JSON response'] });
    const result = await run();
    expect(result.success).toBe(false);
    expect(logged()).toMatchObject({ status: 'FAILURE', recordsReturned: 0 });
    expect(logged().errorMessage).toMatch(/non-JSON/);
    expect(sendAlert).toHaveBeenCalledOnce();
    expect(upsertIPO).not.toHaveBeenCalled();
  });

  it('no rows after a run that had rows is FAILURE', async () => {
    scrapeNSEIPOs.mockResolvedValue({ ipos: [], subscriptions: [] });
    getRecentLogs.mockResolvedValueOnce([{ status: 'SUCCESS', recordsReturned: 7 }]);
    await run();
    expect(logged()).toMatchObject({ status: 'FAILURE', recordsReturned: 0 });
    expect(logged().errorMessage).toMatch(/no IPO rows/);
  });

  it('no rows with none in the last day is an ordinary empty run', async () => {
    scrapeNSEIPOs.mockResolvedValue({ ipos: [], subscriptions: [] });
    getRecentLogs.mockResolvedValueOnce([{ status: 'SUCCESS', recordsReturned: 0 }, { status: 'FAILURE', recordsReturned: null }]);
    await run();
    expect(logged()).toMatchObject({ status: 'SUCCESS', recordsReturned: 0 });
    expect(sendAlert).not.toHaveBeenCalled();
  });
});
