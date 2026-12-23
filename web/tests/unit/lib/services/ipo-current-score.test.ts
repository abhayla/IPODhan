/**
 * E-score-frozen: a score is worked out from the current inputs, and is not shown when an input
 * is missing or out of date. Inputs are the production reads of 23 Dec 2026 15:03 IST.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', async () => ({ getDb: vi.fn(), ...(await vi.importActual<object>('@ipodhan/shared/db/schema')) }));

import { currentScore } from '@/lib/services/ipo-current-score';
import type { IPODataBundle } from '@/lib/services/ipo-scoring-realtime';

const NOW = new Date('2026-12-23T09:45:00Z');

// ipodhan.com/api/ipos/sagar-defence-engineering: no financials at all, subscription 0.09x.
const sagar = {
  ipo: { id: 'sagar', status: 'OPEN', closeDate: '2026-12-24', issueSize: '350000000' },
  financial: null,
  industryPe: null,
  statements: [],
  valuationRows: [],
  latestSubscription: { timestamp: new Date('2026-12-23T09:33:06Z'), totalSubscription: '0.09', qibSubscription: '0.00' },
  listing: null,
} as unknown as IPODataBundle;

// The same IPO with every scored input filled (supreet-chemicals' revenue and profit).
const full = {
  ...sagar,
  ipo: { ...sagar.ipo, priceRangeMax: 90 },
  financial: { revenueFy2023: '312.74', revenueFy2024: '239.76', profitFy2024: '25.59', roe: '12.5', kpiPeriods: { roe: { fy: 2026, v: 12.5 } } },
  statements: [{ fiscalYear: 2026, basis: 'RESTATED', unit: 'CRORE', epsDiluted: '5.00', pat: '25.59' }],
} as unknown as IPODataBundle;

describe('currentScore', () => {
  it('gives no score when the financials are missing (Sagar Defence, shown as 0.8/10 on prod)', () => {
    const r = currentScore(sagar, NOW);
    expect(r.score).toBeNull();
    expect(r.missing).toEqual(['revenue', 'profit', 'roe', 'peRatio']);
  });

  it('gives a score stamped now, with no verdict and no advice text, when every input is current', () => {
    const r = currentScore(full, NOW);
    expect(r.missing).toEqual([]);
    expect(r.score?.calculatedAt).toEqual(NOW);
    expect(r.score?.totalScore).toBeGreaterThan(0);
    expect(r.score).not.toHaveProperty('verdict');
    expect(r.score).not.toHaveProperty('reasoning');
  });

  it('follows a changed input: a higher subscription raises the score', () => {
    const hot = { ...full, latestSubscription: { ...full.latestSubscription!, totalSubscription: '120', qibSubscription: '60' } };
    expect(currentScore(hot, NOW).score!.totalScore).toBeGreaterThan(currentScore(full, NOW).score!.totalScore);
  });

  it('open bidding: a reading older than a day is out of date', () => {
    const old = { ...full, latestSubscription: { ...full.latestSubscription!, timestamp: new Date('2026-12-22T09:00:00Z') } };
    expect(currentScore(old, NOW).missing).toEqual(['subscription']);
  });

  it('bidding over: a reading taken before the close day is out of date', () => {
    const closed = { ...full, ipo: { ...full.ipo, status: 'CLOSED', closeDate: '2026-12-22' } } as IPODataBundle;
    const early = { ...closed, latestSubscription: { ...full.latestSubscription!, timestamp: new Date('2026-12-21T11:00:00Z') } };
    expect(currentScore(early, NOW).missing).toEqual(['subscription']);
    expect(currentScore(closed, NOW).missing).toEqual([]);
  });

  // OD-291: the listing gain is not an input, so a listed IPO is not held back for it.
  it('listed: does not need the listing gain', () => {
    const listed = { ...full, ipo: { ...full.ipo, status: 'LISTED', closeDate: '2026-12-15' } } as IPODataBundle;
    expect(currentScore(listed, NOW).missing).toEqual([]);
    expect(currentScore(listed, NOW).score!.totalScore).toBe(currentScore(full, NOW).score!.totalScore);
  });
});
