import { describe, it, expect } from 'vitest';
import { computeAllotmentChance, formatOneIn, formatChancePercent } from '@/lib/utils/allotment-chance';

const base = {
  status: 'CLOSED',
  closeDate: '2026-12-10',
  retailSubscription: '5.00',
  snapshotAt: new Date('2026-12-11T06:00:00Z'),
};

describe('computeAllotmentChance', () => {
  it('gives 1 in N for an oversubscribed retail book read on a later IST day', () => {
    expect(computeAllotmentChance(base)).toEqual({ kind: 'oversubscribed', multiple: 5, oneIn: 5, percent: 20 });
  });
  it('is blank when the snapshot is from the close day (not final)', () => {
    expect(computeAllotmentChance({ ...base, snapshotAt: new Date('2026-12-10T13:30:00Z') })).toBeNull();
  });
  it('treats a snapshot at 00:10 IST the next day (18:40Z) as a later IST day', () => {
    expect(computeAllotmentChance({ ...base, snapshotAt: new Date('2026-12-10T18:40:00Z') })?.kind).toBe('oversubscribed');
  });
  it('is blank for OPEN, UPCOMING and missing inputs', () => {
    expect(computeAllotmentChance({ ...base, status: 'OPEN' })).toBeNull();
    expect(computeAllotmentChance({ ...base, status: 'UPCOMING' })).toBeNull();
    expect(computeAllotmentChance({ ...base, retailSubscription: null })).toBeNull();
    expect(computeAllotmentChance({ ...base, closeDate: null })).toBeNull();
    expect(computeAllotmentChance({ ...base, snapshotAt: undefined })).toBeNull();
    expect(computeAllotmentChance({ ...base, retailSubscription: 'abc' })).toBeNull();
    expect(computeAllotmentChance({ ...base, retailSubscription: 0 })).toBeNull();
  });
  it('reports a book at or below 1x as not oversubscribed', () => {
    expect(computeAllotmentChance({ ...base, retailSubscription: 0.95 })).toEqual({ kind: 'not-oversubscribed', multiple: 0.95 });
    expect(computeAllotmentChance({ ...base, retailSubscription: 1 })?.kind).toBe('not-oversubscribed');
  });
  it('accepts a Date or a long ISO close date', () => {
    expect(computeAllotmentChance({ ...base, closeDate: '2026-12-10T00:00:00.000Z' })?.kind).toBe('oversubscribed');
  });
});

describe('formatting', () => {
  it('formats 1 in N and percent', () => {
    expect(formatOneIn(5)).toBe('5');
    expect(formatOneIn(5.26)).toBe('5.3');
    expect(formatOneIn(42.4)).toBe('42');
    expect(formatChancePercent(20)).toBe('20%');
    expect(formatChancePercent(1.9)).toBe('1.9%');
  });
});
