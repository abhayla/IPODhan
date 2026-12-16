import { describe, it, expect, vi } from 'vitest';
import { isHealthyEmptyRead } from '../../../src/services/healthy-empty-read.js';
import { ScraperMetricsTracker } from '../../../src/services/scraper-metrics-tracker.js';

const quiet = { statusRestricted: true, inScopeDbCount: 0, scrapedRows: 400, statusRestrictedSkips: 400, iposProcessed: 0, iposFailed: 0, errorCount: 0 };

describe('isHealthyEmptyRead truth table (E-aggregator-quiet-week)', () => {
  it('quiet week: whole list read, every row skipped by the status restriction -> healthy', () => {
    expect(isHealthyEmptyRead(quiet)).toBe(true);
  });
  it('the database still holds an in-scope IPO the source no longer lists: strike (R1845-1)', () => {
    expect(isHealthyEmptyRead({ ...quiet, inScopeDbCount: 2 })).toBe(false);
  });
  it('the in-scope count could not be read: strike (fail closed)', () => {
    expect(isHealthyEmptyRead({ ...quiet, inScopeDbCount: null })).toBe(false);
  });
  it('empty list (0 rows scraped) stays a strike', () => {
    expect(isHealthyEmptyRead({ ...quiet, scrapedRows: 0, statusRestrictedSkips: 0 })).toBe(false);
  });
  it('rows skipped for another reason than the restriction stays a strike', () => {
    expect(isHealthyEmptyRead({ ...quiet, statusRestrictedSkips: 399 })).toBe(false);
  });
  it('any scrape error or failed row stays a strike', () => {
    expect(isHealthyEmptyRead({ ...quiet, errorCount: 1 })).toBe(false);
    expect(isHealthyEmptyRead({ ...quiet, iposFailed: 1 })).toBe(false);
  });
  it('an unrestricted run that processed nothing stays a strike', () => {
    expect(isHealthyEmptyRead({ ...quiet, statusRestricted: false })).toBe(false);
  });
});

describe('zero-yield streak with a healthy empty read', () => {
  function tracker() {
    const store = new Map<string, string>();
    const redis = {
      get: vi.fn(async (k: string) => store.get(k) ?? null),
      incr: vi.fn(async (k: string) => { const n = parseInt(store.get(k) ?? '0', 10) + 1; store.set(k, String(n)); return n; }),
      del: vi.fn(async (k: string) => { store.delete(k); return 1; }),
      expire: vi.fn(async () => 1),
    };
    return new ScraperMetricsTracker(redis as any);
  }
  it('never reaches DEGRADED across many quiet cycles and clears an earlier streak', async () => {
    const t = tracker();
    await t.recordZeroYieldCycle('CHITTORGARH', 0);
    await t.recordZeroYieldCycle('CHITTORGARH', 0);
    for (let i = 0; i < 6; i++) {
      const streak = await t.recordZeroYieldCycle('CHITTORGARH', 0, { healthyEmptyRead: true });
      expect(t.isZeroYieldDegraded(streak)).toBe(false);
    }
    expect(await t.getConsecutiveZeroYield('CHITTORGARH')).toBe(0);
  });
  it('without the flag three zero cycles still degrade', async () => {
    const t = tracker();
    let s = 0;
    for (let i = 0; i < 3; i++) s = await t.recordZeroYieldCycle('CHITTORGARH', 0);
    expect(t.isZeroYieldDegraded(s)).toBe(true);
  });
});
