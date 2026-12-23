import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * E-A36c: a NEW IPO that the consolidation door skips must not be created by the
 * persister fallback. The fallback (`upsertIPO`) runs only guardLotEconomics before
 * its create, so it skipped the OD-21 gate (gate, normalization, matrix bounds,
 * incapable-source refusal) that the main door runs. The three real skip shapes
 * are driven through the real processIPO; an EXISTING row keeps the fallback.
 */
const mockFindBySlug = vi.fn();
const mockFindByNormalizedName = vi.fn();
const mockIsIPOLocked = vi.fn();
const mockFilterProtectedFields = vi.fn();
const mockUpdate = vi.fn();
const mockRecordHints = vi.fn();
const mockConsolidatedUpsert = vi.fn();
const upsertIPOMock = vi.fn().mockResolvedValue('ipo-upserted-id');

const flags = { ENABLE_DATA_CONSOLIDATION: false, DEBUG_DATA_FLOW: false };

vi.mock('../../src/config/feature-flags.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/config/feature-flags.js')>();
  return { ...actual, FEATURE_FLAGS: flags };
});

vi.mock('@ipodhan/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ipodhan/shared')>();
  return {
    ...actual,
    db: {},
    getRedisClient: () => ({}),
    IPORepository: vi.fn().mockImplementation(() => ({
      findBySlug: mockFindBySlug,
      findByNormalizedName: mockFindByNormalizedName,
      findByFuzzyName: vi.fn().mockResolvedValue(null),
      update: mockUpdate,
      updateDocumentSourceHints: vi.fn().mockResolvedValue({ id: 'x', slug: 'x' }),
    })),
    SubscriptionRepository: vi.fn().mockImplementation(() => ({})),
    ScraperLogRepository: vi.fn().mockImplementation(() => ({
      create: vi.fn().mockResolvedValue({}),
      getRecentLogs: vi.fn().mockResolvedValue([]),
    })),
    FieldSourcesRepository: vi.fn().mockImplementation(() => ({})),
    DataConflictsRepository: vi.fn().mockImplementation(() => ({})),
    createFieldProtectionService: vi.fn().mockReturnValue({
      isIPOLocked: mockIsIPOLocked,
      filterProtectedFields: mockFilterProtectedFields,
      isFieldProtected: vi.fn().mockResolvedValue({ isProtected: false }),
    }),
  };
});

vi.mock('../../src/services/data-persister.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/data-persister.js')>();
  return {
    ...actual,
    recordDocumentSourceHints: mockRecordHints,
    upsertIPO: upsertIPOMock,
  };
});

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
    consolidatedUpsertIPO: mockConsolidatedUpsert,
  })),
}));

vi.mock('../../src/services/scraper-failure-tracker.js', () => ({
  scraperFailureTracker: { recordSuccess: vi.fn(), recordFailure: vi.fn() },
}));

vi.mock('../../src/services/selector-degradation-monitor.js', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('../../src/services/selector-degradation-monitor.js')
  >();
  return {
    ...actual,
    evaluateAndRecordDegradation: vi
      .fn()
      .mockResolvedValue({ coldStart: true, degraded: false, reasons: [] }),
  };
});


const SHAPES: Record<string, any> = {
  ERROR: { ipoId: 'new', isNew: true, skipped: true, locked: true, skipReason: 'ERROR: create failed' },
  HELD_FOR_REVIEW: { ipoId: 'new', isNew: true, skipped: true, locked: false, skipReason: 'HELD_FOR_REVIEW' },
  LOCK_NOT_ACQUIRED: { ipoId: 'new', isNew: true, skipped: true, locked: false, skipReason: 'LOCK_NOT_ACQUIRED' },
};

async function runOnce(restricted = false) {
  const { BaseScraperOrchestrator } = await import('../../src/base/BaseScraperOrchestrator.js');
  const raw = { companyName: 'Acme Industries Limited', offeringType: 'IPO', segment: 'MAINBOARD', status: 'UPCOMING', verifierUrl: 'https://www.chittorgarh.com/ipo/acme-ipo/9999/' };
  class TestOrchestrator extends BaseScraperOrchestrator<any> {
    protected getScraperName() { return 'CHITTORGARH' as const; }
    protected async scrapeData() { return { ipos: [raw], subscriptions: [] }; }
    protected validateIPO(ipo: any) { return { success: true as const, data: ipo }; }
  }
  const o = new TestOrchestrator();
  if (restricted) (o as any).restrictToStatuses(['UPCOMING', 'OPEN']);
  return o.run();
}

describe('E-A36c: a skipped NEW IPO is not created by the persister fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flags.ENABLE_DATA_CONSOLIDATION = true;
    mockIsIPOLocked.mockResolvedValue(false);
    mockFindBySlug.mockResolvedValue(null);
    mockFindByNormalizedName.mockResolvedValue(null);
  });

  for (const [name, shape] of Object.entries(SHAPES)) {
    it(`${name}: no upsertIPO, no hint, no snapshot; ${name === 'ERROR' ? 'counted as failed with slug and reason' : 'stays skipped'}`, async () => {
      mockConsolidatedUpsert.mockResolvedValue(shape);
      const result = await runOnce();

      expect(upsertIPOMock).not.toHaveBeenCalled();
      expect(mockRecordHints).not.toHaveBeenCalled();
      expect(result.iposInserted).toBe(0);
      expect(result.iposUpdated).toBe(0);
      if (name === 'ERROR') {
        expect(result.iposFailed).toBe(1);
        expect(result.errors.join(' ')).toContain('ERROR: create failed');
        expect(result.errors.join(' ')).toContain('acme-industries');
        expect(result.success).toBe(false);
      } else {
        expect(result.iposFailed).toBe(0);
        expect(result.iposSkipped).toBe(1);
      }
    }, 60000);
  }

  it('a skipped new IPO under a status restriction is not counted as created and logs no creation line', async () => {
    mockConsolidatedUpsert.mockResolvedValue(SHAPES.HELD_FOR_REVIEW);
    const loggerModule = await import('../../src/utils/logger.js');
    const infoSpy = vi.spyOn(loggerModule.default, 'info');
    await runOnce(true);
    const created = infoSpy.mock.calls.find((c) => c[1] === 'created new live IPO under a status-restricted run');
    const summary = infoSpy.mock.calls.find((c) => String(c[1]).startsWith('Status restriction active'));
    expect(created).toBeUndefined();
    expect(summary?.[0]).toMatchObject({ createdUnderRestriction: 0 });
    infoSpy.mockRestore();
  }, 60000);

  it('an EXISTING row still falls back to upsertIPO when consolidation is skipped (unchanged)', async () => {
    mockFindBySlug.mockResolvedValue({ id: 'ipo-existing-id', companyName: 'Acme Industries Limited', status: 'UPCOMING' });
    mockFindByNormalizedName.mockResolvedValue({ id: 'ipo-existing-id', companyName: 'Acme Industries Limited', status: 'UPCOMING' });
    mockFilterProtectedFields.mockImplementation(async (_i: string, _t: string, d: unknown) => ({ filtered: d }));
    mockConsolidatedUpsert.mockResolvedValue({ ...SHAPES.HELD_FOR_REVIEW, ipoId: 'ipo-existing-id', isNew: false });
    const result = await runOnce();
    expect(upsertIPOMock).toHaveBeenCalledTimes(1);
    expect(result.iposUpdated).toBe(1);
  }, 60000);

  it('an EXISTING row whose re-read failed is counted as failed and gets no fallback write (E-kept-fields-write-back)', async () => {
    mockFindBySlug.mockResolvedValue({ id: 'ipo-existing-id', companyName: 'Acme Industries Limited', status: 'UPCOMING' });
    mockFindByNormalizedName.mockResolvedValue({ id: 'ipo-existing-id', companyName: 'Acme Industries Limited', status: 'UPCOMING' });
    mockFilterProtectedFields.mockImplementation(async (_i: string, _t: string, d: unknown) => ({ filtered: d }));
    mockConsolidatedUpsert.mockResolvedValue({
      ipoId: '', isNew: false, skipped: true, locked: true,
      skipReason: 'ERROR: ROW_REREAD_FAILED: ipo ipo-existing-id not written, its row could not be re-read (timeout)',
    });
    const result = await runOnce();
    expect(upsertIPOMock).not.toHaveBeenCalled();
    expect(result.iposUpdated).toBe(0);
    expect(result.iposFailed).toBe(1);
    expect(result.errors.join(' ')).toContain('ROW_REREAD_FAILED');
  }, 60000);
});
