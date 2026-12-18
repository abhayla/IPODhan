/**
 * E-price-job-stall-alert: the 15-minute price job is the only writer of current quotes; when it stops, readers
 * see blanks with no error. These tests pin when the monitor pages and, as much, when it must stay silent.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  decidePriceJobStall,
  checkPriceJobStall,
  PRICE_JOB_STALL_LIMIT_MS,
} from '../../../src/services/price-job-stall-monitor.js';

// Friday 2026-12-18. IST = UTC + 5:30.
const at = (istHm: string) => {
  const [h, m] = istHm.split(':').map(Number);
  return new Date(Date.UTC(2026, 11, 18, h, m) - 330 * 60_000);
};
const minutesBefore = (d: Date, min: number) => new Date(d.getTime() - min * 60_000);

describe('decidePriceJobStall', () => {
  const base = { isTradingDay: true, candidateCount: 12 };

  it('stalled: market hours, newest as-of older than 45 minutes', () => {
    const now = at('12:00');
    const v = decidePriceJobStall({ ...base, now, newestAsOf: minutesBefore(now, 46) });
    expect(v).toMatchObject({ stalled: true, reason: 'stalled' });
  });

  it('stalled: candidates exist and none has any as-of', () => {
    expect(decidePriceJobStall({ ...base, now: at('12:00'), newestAsOf: null })).toMatchObject({ stalled: true, ageMs: null });
  });

  it('ok at exactly the limit and when fresh', () => {
    const now = at('12:00');
    expect(decidePriceJobStall({ ...base, now, newestAsOf: new Date(now.getTime() - PRICE_JOB_STALL_LIMIT_MS) }).stalled).toBe(false);
    expect(decidePriceJobStall({ ...base, now, newestAsOf: minutesBefore(now, 5) })).toMatchObject({ stalled: false, reason: 'ok' });
  });

  it('silent in the first 45 minutes after the open (yesterday close is the newest as-of)', () => {
    const now = at('09:50');
    expect(decidePriceJobStall({ ...base, now, newestAsOf: minutesBefore(now, 1100) })).toMatchObject({ stalled: false, reason: 'grace-after-open' });
    expect(decidePriceJobStall({ ...base, now: at('10:01'), newestAsOf: null }).stalled).toBe(true);
  });

  it('silent outside market hours, on weekends, on a holiday and with no candidates', () => {
    expect(decidePriceJobStall({ ...base, now: at('16:00'), newestAsOf: null }).reason).toBe('outside-market-hours');
    const saturday = new Date(at('12:00').getTime() + 86_400_000);
    expect(decidePriceJobStall({ ...base, now: saturday, newestAsOf: null }).reason).toBe('outside-market-hours');
    expect(decidePriceJobStall({ ...base, isTradingDay: false, now: at('12:00'), newestAsOf: null }).reason).toBe('holiday');
    expect(decidePriceJobStall({ ...base, candidateCount: 0, now: at('12:00'), newestAsOf: null }).reason).toBe('no-candidates');
  });
});

describe('checkPriceJobStall', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    process.env.NOTIFIER_URL = 'http://127.0.0.1:3300';
    process.env.NOTIFIER_KEY = 'test-key';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    delete process.env.NOTIFIER_URL;
    delete process.env.NOTIFIER_KEY;
  });

  const dbReturning = (row: { candidateCount: number; newestAsOf: Date | null }) =>
    ({ select: () => ({ from: () => ({ leftJoin: () => ({ where: () => Promise.resolve([{ candidateCount: row.candidateCount, newestNse: row.newestAsOf, newestBse: null }]) }) }) }) }) as any;
  const open = { isHoliday: async () => false };

  it('pages one P1 when stalled, with a per-hour dedupe key', async () => {
    const now = at('12:10');
    const db = dbReturning({ candidateCount: 9, newestAsOf: new Date('2026-12-18T05:00:00Z') }); // 10:30 IST, 100 min old
    const v = await checkPriceJobStall(db, now, open);
    expect(v.stalled).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent).toMatchObject({ severity: 'P1', type: 'price-job-stall', dedupeKey: 'price-job-stall:2026-12-18T12' });
  });

  it('does not page when a recent as-of exists, on a holiday, or outside hours (and skips the DB outside hours)', async () => {
    const now = at('12:10');
    await checkPriceJobStall(dbReturning({ candidateCount: 9, newestAsOf: minutesBefore(now, 10) }), now, open);
    await checkPriceJobStall(dbReturning({ candidateCount: 9, newestAsOf: null }), now, { isHoliday: async () => true });
    const select = vi.fn();
    await checkPriceJobStall({ select } as any, at('18:00'), open);
    expect(select).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('treats a failed holiday lookup as a trading day', async () => {
    const now = at('12:10');
    const v = await checkPriceJobStall(dbReturning({ candidateCount: 3, newestAsOf: null }), now, { isHoliday: async () => { throw new Error('db down'); } });
    expect(v.stalled).toBe(true);
  });
});
