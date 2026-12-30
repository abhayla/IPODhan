import { describe, it, expect, vi } from 'vitest';

/**
 * E-utazzo-dates-conflict (review B2 on PR 2355): admin-held dates are filtered out of the record before the
 * write doors see it, so the one-day window has to be judged on the record as the exchange sent it. Otherwise
 * the status read off the refused window (CLOSED) is written on its own.
 */
const row = vi.hoisted(() => ({ id: 'held-id', slug: 'held-dates-limited', companyName: 'Held Dates Limited', offeringType: 'IPO', status: 'UPCOMING', openDate: '2026-12-28', closeDate: '2026-12-30' }));
const mockUpsert = vi.hoisted(() => vi.fn());

vi.mock('@ipodhan/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ipodhan/shared')>()),
  db: {},
  getRedisClient: () => ({}),
  IPORepository: vi.fn().mockImplementation(() => ({
    findBySlug: vi.fn().mockResolvedValue(row),
    findByNormalizedName: vi.fn().mockResolvedValue(row),
    findByFuzzyName: vi.fn().mockResolvedValue(null),
    findByIdUncached: vi.fn().mockResolvedValue(row),
  })),
  SubscriptionRepository: vi.fn().mockImplementation(() => ({})),
  ScraperLogRepository: vi.fn().mockImplementation(() => ({ create: vi.fn().mockResolvedValue({}), getRecentLogs: vi.fn().mockResolvedValue([]) })),
  FieldSourcesRepository: vi.fn().mockImplementation(() => ({})),
  DataConflictsRepository: vi.fn().mockImplementation(() => ({})),
  createFieldProtectionService: vi.fn().mockReturnValue({
    isIPOLocked: vi.fn().mockResolvedValue(false),
    // The admin holds both dates.
    filterProtectedFields: vi.fn().mockImplementation(async (_id: string, _table: string, data: Record<string, unknown>) => {
      const { openDate: _open, closeDate: _close, ...filtered } = data;
      return { filtered };
    }),
    isFieldProtected: vi.fn().mockResolvedValue({ isProtected: false }),
  }),
}));

vi.mock('../../src/services/data-persister.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/data-persister.js')>()),
  upsertIPO: mockUpsert.mockResolvedValue('held-id'),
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

vi.mock('../../src/services/scraper-failure-tracker.js', () => ({
  scraperFailureTracker: {
    recordSuccess: vi.fn(),
    recordFailure: vi.fn(),
  },
}));

vi.mock('../../src/services/selector-degradation-monitor.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/selector-degradation-monitor.js')>();
  return {
    ...actual,
    evaluateAndRecordDegradation: vi.fn().mockResolvedValue({
      coldStart: true,
      degraded: false,
      reasons: [],
    }),
  };
});

describe('processIPO: a one-day exchange window with admin-held dates', () => {
  it('does not write the CLOSED status read off the refused window', async () => {
    const { BaseScraperOrchestrator } = await import('../../src/base/BaseScraperOrchestrator.js');
    const record = { companyName: 'Held Dates Limited', offeringType: 'IPO', openDate: '2026-12-24', closeDate: '2026-12-24', status: 'CLOSED', lotSize: 2000 };

    class BseOrchestrator extends BaseScraperOrchestrator<any> {
      protected getScraperName() {
        return 'BSE' as const;
      }
      protected async scrapeData() {
        return { ipos: [record], subscriptions: [] };
      }
      protected validateIPO(ipo: any) {
        return { success: true as const, data: ipo };
      }
    }

    await new BseOrchestrator().run();

    expect(mockUpsert).toHaveBeenCalledTimes(1);
    const written = mockUpsert.mock.calls[0][1] as Record<string, unknown>;
    expect(written).toMatchObject({ lotSize: 2000 });
    expect(written).not.toHaveProperty('status');
  }, 20000);
});
