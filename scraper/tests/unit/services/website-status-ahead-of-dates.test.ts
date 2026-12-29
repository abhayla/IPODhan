import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DataConsolidationService, fallbackDoorMayReplaceStoredValue } from '../../../src/services/data-consolidation-service.js';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import type { FieldSourcesRepository, DataConflictsRepository } from '@ipodhan/shared';

// Mirrors deepa-consolidation-guards.test.ts: spread the real module first so
// only the flags this suite cares about are overridden.
vi.mock('../../../src/config/feature-flags.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/config/feature-flags.js')>()),
  FEATURE_FLAGS: {
    ENABLE_SOURCE_TRACKING: true,
    ENABLE_CONFLICT_DETECTION: true,
    ENABLE_DATA_CONSOLIDATION: true,
    SHADOW_MODE: false,
    DEBUG_DATA_FLOW: false,
    ENABLE_EARLY_DETECTION: false,
    SOURCE_TRACKING_PERCENTAGE: 100,
    CONFLICT_DETECTION_PERCENTAGE: 100,
    CONSOLIDATION_PERCENTAGE: 100,
    MAX_CONFLICTS_PER_IPO: 50,
    SOURCE_TRACKING_BATCH_SIZE: 100,
    ENABLED_SCRAPERS: [],
    ENABLED_IPO_IDS: [],
  },
  shouldUseFeature: () => true,
  getFeatureStatus: vi.fn(),
  validateFeatureFlags: vi.fn(),
  logFeatureFlags: vi.fn(),
}));

/**
 * E-one-day-window-sets-closed (requirement 1.5): the status follows the dates and the exchange,
 * never a website's label alone. A website's label may not run ahead of the stored bidding window.
 */
const repo = { findByIPOId: vi.fn(), trackFieldUpdate: vi.fn(), findByField: vi.fn() } as unknown as FieldSourcesRepository;
const conflicts = { logConflict: vi.fn(), upsertConflict: vi.fn(), autoResolveConverged: vi.fn(), findUnresolvedForIPO: vi.fn() } as unknown as DataConflictsRepository;

const day = (offset: number) => istDayIso(new Date(Date.now() + offset * 86_400_000));

const row = (fieldName: string, source: string, value: unknown) =>
  ({ ipoId: 'ipo-1', tableName: 'ipos', rowKey: '', fieldName, source, value, confidence: 100, dataLineage: null, previousValue: null, previousSource: null, updatedAt: new Date(Date.now() - 86_400_000), createdAt: new Date(Date.now() - 86_400_000) }) as any;

async function run(opts: {
  source: 'NSE' | 'BSE' | 'CHITTORGARH' | 'ADMIN';
  stored: { status: string; openDate: string | null; closeDate: string | null };
  holder: string;
  incoming: Record<string, unknown>;
}) {
  const { status, openDate, closeDate } = opts.stored;
  vi.mocked(repo.findByIPOId).mockResolvedValue([
    row('status', opts.holder, status),
    ...(openDate ? [row('openDate', opts.holder, openDate)] : []),
    ...(closeDate ? [row('closeDate', opts.holder, closeDate)] : []),
  ]);
  const service = new DataConsolidationService(repo, conflicts);
  const result = await service.consolidateIPOData({
    ipoId: 'ipo-1',
    tableName: 'ipos',
    incomingData: opts.incoming,
    source: opts.source,
    existingData: { status, openDate, closeDate, offeringType: 'IPO', segment: 'MAINBOARD' } as any,
    scrapedAt: new Date(),
  });
  const value = (name: string) => result.fieldResults.find((f) => f.fieldName === name)?.finalValue;
  return { value, field: (name: string) => result.fieldResults.find((f) => f.fieldName === name) };
}

describe("a website's status may not run ahead of the bidding window", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(conflicts.upsertConflict).mockResolvedValue({} as any);
  });

  for (const holder of ['CHITTORGARH', 'DRHP', 'BSE']) {
    it(`a Chittorgarh one-day window labelled CLOSED does not close an IPO still bidding (stored from ${holder})`, async () => {
      const r = await run({
        source: 'CHITTORGARH',
        holder,
        stored: { status: 'OPEN', openDate: day(-1), closeDate: day(1) },
        incoming: { openDate: day(-5), closeDate: day(-5), status: 'CLOSED' },
      });
      expect(r.value('status')).toBe('OPEN');
    });
  }

  it('keeps UPCOMING when the label says OPEN before the stored open date', async () => {
    const r = await run({
      source: 'CHITTORGARH', holder: 'CHITTORGARH',
      stored: { status: 'UPCOMING', openDate: day(2), closeDate: day(4) },
      incoming: { status: 'OPEN' },
    });
    expect(r.value('status')).toBe('UPCOMING');
    expect(r.field('status')?.rejectedSources?.[0]?.reason).toBe('STATUS_AHEAD_OF_DATES');
  });

  it('refuses a LISTED label while the window has not ended', async () => {
    const r = await run({
      source: 'CHITTORGARH', holder: 'CHITTORGARH',
      stored: { status: 'OPEN', openDate: day(-1), closeDate: day(0) },
      incoming: { status: 'LISTED' },
    });
    expect(r.value('status')).toBe('OPEN');
  });

  it('accepts CLOSED from a website once the stored window has ended', async () => {
    const r = await run({
      source: 'CHITTORGARH', holder: 'CHITTORGARH',
      stored: { status: 'OPEN', openDate: day(-4), closeDate: day(-1) },
      incoming: { status: 'CLOSED' },
    });
    expect(r.value('status')).toBe('CLOSED');
  });

  it('no exchange reading and no stored dates: a website label alone does not close the IPO', async () => {
    const r = await run({
      source: 'CHITTORGARH', holder: 'CHITTORGARH',
      stored: { status: 'UPCOMING', openDate: null, closeDate: null },
      incoming: { openDate: day(-5), closeDate: day(-5), status: 'CLOSED' },
    });
    expect(r.value('status')).toBe('UPCOMING');
  });

  for (const [name, openDate] of [['two days before it opens', day(2)], ['while it is bidding', day(-1)]] as const) {
    it(`blank stored close date: the record's own window does not close the IPO ${name}`, async () => {
      const r = await run({
        source: 'CHITTORGARH', holder: 'DRHP',
        stored: { status: openDate > day(0) ? 'UPCOMING' : 'OPEN', openDate, closeDate: null },
        incoming: { openDate: day(-5), closeDate: day(-5), status: 'CLOSED' },
      });
      expect(r.value('status')).not.toBe('CLOSED');
    });
  }

  it('the exchange says CLOSED while the stored dates say open: the exchange is followed', async () => {
    const r = await run({
      source: 'BSE', holder: 'BSE',
      stored: { status: 'OPEN', openDate: day(-1), closeDate: day(1) },
      incoming: { status: 'CLOSED' },
    });
    expect(r.value('status')).toBe('CLOSED');
  });

  it('the exchange moving the close date one day later is accepted, and a website CLOSED does not undo it', async () => {
    const ext = await run({
      source: 'BSE', holder: 'BSE',
      stored: { status: 'UPCOMING', openDate: day(1), closeDate: day(3) },
      incoming: { openDate: day(1), closeDate: day(4), status: 'UPCOMING' },
    });
    expect(ext.value('closeDate')).toBe(day(4));
    const after = await run({
      source: 'CHITTORGARH', holder: 'BSE',
      stored: { status: 'OPEN', openDate: day(-3), closeDate: day(1) },
      incoming: { closeDate: day(0), status: 'CLOSED' },
    });
    expect(after.value('status')).toBe('OPEN');
  });
});

describe('the fallback door applies the same rule', () => {
  const base = { fieldName: 'status', holderSource: 'CHITTORGARH' as const, incomingSource: 'CHITTORGARH' as const, ipoId: 'ipo-1', segment: 'MAINBOARD', listingExchanges: null, ipoStatus: 'OPEN', storedValue: 'OPEN', incomingValue: 'CLOSED' };
  it('keeps the stored status when a website runs ahead of the stored window', () => {
    expect(fallbackDoorMayReplaceStoredValue({ ...base, storedDates: { openDate: day(-1), closeDate: day(1) } })).toEqual({ allowed: false, reason: 'STATUS_AHEAD_OF_DATES' });
  });
});
