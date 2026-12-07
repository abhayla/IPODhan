/**
 * Unit tests for the IPO list live-metrics merge (T-261, issue #89).
 *
 * Regression guard for the defect these tests were written against: `/api/ipos`
 * served the permanently-NULL `ipos.subscription_*` columns, so every open IPO
 * looked like it had no subscription even though `subscriptions` held fresh rows
 * for it. Since OD-172 the merge carries no GMP at all.
 */

import { describe, it, expect } from 'vitest';
import {
  mergeLiveMetrics,
  type LiveMetricsSnapshot,
} from '@/lib/repositories/live-metrics-merge';

const snapshot = (over: Partial<LiveMetricsSnapshot> = {}): LiveMetricsSnapshot => ({
  subscriptionTotal: '0.95',
  subscriptionRetail: '0.67',
  subscriptionQib: '1.69',
  subscriptionHni: '0.63',
  subscriptionTimestamp: new Date('2026-08-21T23:44:23.400Z'),
  ...over,
});

const emptyRow = () => ({
  id: 'ipo-1',
  companyName: 'Augmont Enterprises Ltd.',
  subscriptionTotal: null,
  subscriptionRetail: null,
  subscriptionQib: null,
  subscriptionHni: null,
});

describe('mergeLiveMetrics', () => {
  it('fills the NULL list columns from the newest time-series snapshot', () => {
    const merged = mergeLiveMetrics(emptyRow(), snapshot());

    expect(merged.subscriptionTotal).toBe('0.95');
    expect(merged.subscriptionRetail).toBe('0.67');
    expect(merged.subscriptionQib).toBe('1.69');
    expect(merged.subscriptionHni).toBe('0.63');
  });

  it('records honest attribution for the derived values', () => {
    const merged = mergeLiveMetrics(emptyRow(), snapshot());
    expect(merged.subscriptionUpdatedAt).toBe('2026-08-21T23:44:23.400Z');
  });

  it('adds no GMP field to the row (OD-172)', () => {
    const merged = mergeLiveMetrics(emptyRow(), snapshot()) as Record<string, unknown>;
    expect(Object.keys(merged).filter((k) => /gmp/i.test(k))).toEqual([]);
  });

  it('keeps a stored value and does NOT claim it came from the time series', () => {
    const merged = mergeLiveMetrics({ ...emptyRow(), subscriptionTotal: '3.10' }, snapshot());

    expect(merged.subscriptionTotal).toBe('3.10');
    expect(merged.subscriptionUpdatedAt).toBeNull();
  });

  it('preserves a real subscription of 0 — an unbid category is a value, not a miss', () => {
    const merged = mergeLiveMetrics(emptyRow(), snapshot({ subscriptionTotal: 0 }));
    expect(merged.subscriptionTotal).toBe(0);
    expect(merged.subscriptionUpdatedAt).toBe('2026-08-21T23:44:23.400Z');
  });

  it('leaves everything null when the IPO has no time-series rows — never fabricates', () => {
    const merged = mergeLiveMetrics(emptyRow(), undefined);

    expect(merged.subscriptionTotal).toBeNull();
    expect(merged.subscriptionRetail).toBeNull();
    expect(merged.subscriptionQib).toBeNull();
    expect(merged.subscriptionHni).toBeNull();
    expect(merged.subscriptionUpdatedAt).toBeNull();
  });

  it('does not drop the row\'s other columns', () => {
    const merged = mergeLiveMetrics(emptyRow(), snapshot());
    expect(merged.id).toBe('ipo-1');
    expect(merged.companyName).toBe('Augmont Enterprises Ltd.');
  });

  it('tolerates an unparseable timestamp by reporting no freshness rather than a bad one', () => {
    const merged = mergeLiveMetrics(emptyRow(), snapshot({ subscriptionTimestamp: 'not-a-date' }));
    expect(merged.subscriptionTotal).toBe('0.95');
    expect(merged.subscriptionUpdatedAt).toBeNull();
  });
});
