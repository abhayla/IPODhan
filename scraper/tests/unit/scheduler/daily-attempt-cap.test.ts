import { describe, it, expect } from 'vitest';
import { reserveDailyAttempt, clearAttemptGap, attemptGapKey } from '../../../src/scheduler/daily-attempt-cap.js';

function fakeRedis(failing = false) {
  const store = new Map<string, number>();
  const expires: string[] = [];
  const gaps = new Set<string>();
  return {
    store, expires, gaps,
    incr: async (k: string) => { if (failing) throw new Error('down'); const v = (store.get(k) ?? 0) + 1; store.set(k, v); return v; },
    del: async (k: string) => { if (failing) throw new Error('down'); return gaps.delete(k) ? 1 : 0; },
    set: async (k: string, _v: string, _ex: string, _s: number, _nx: string) => { if (failing) throw new Error('down'); if (gaps.has(k)) return null; gaps.add(k); return 'OK'; },
    expire: async (k: string) => { expires.push(k); return 1; },
  };
}

describe('reserveDailyAttempt', () => {
  it('allows the first N attempts of an IST day and refuses the next', async () => {
    const r = fakeRedis();
    const out = [];
    for (let i = 0; i < 5; i++) out.push((await reserveDailyAttempt(r as never, 'x', '2026-12-14', 3)).allowed);
    expect(out).toEqual([true, true, true, false, false]);
  });
  it('counts each day separately and sets one expiry on the first attempt', async () => {
    const r = fakeRedis();
    await reserveDailyAttempt(r as never, 'x', '2026-12-14', 1);
    await reserveDailyAttempt(r as never, 'x', '2026-12-14', 1);
    expect((await reserveDailyAttempt(r as never, 'x', '2026-12-15', 1)).allowed).toBe(true);
    expect(r.expires).toHaveLength(2);
  });
  it('fails open when redis is down', async () => {
    expect((await reserveDailyAttempt(fakeRedis(true) as never, 'x', '2026-12-14', 1)).allowed).toBe(true);
  });
  it('with a minimum gap, refuses a second attempt in the same gap without using up an attempt', async () => {
    const r = fakeRedis();
    const first = await reserveDailyAttempt(r as never, 'x', '2026-12-14', 8, 10800);
    const second = await reserveDailyAttempt(r as never, 'x', '2026-12-14', 8, 10800);
    expect(first).toEqual({ allowed: true, attempt: 1 });
    expect(second).toEqual({ allowed: false, attempt: 0, reason: 'gap' });
    expect(r.store.get('attempt-cap:x:2026-12-14')).toBe(1);
  });
  it('after the gap passes the next attempt runs, and the day cap still refuses with reason cap', async () => {
    const r = fakeRedis();
    const out = [];
    for (let i = 0; i < 4; i++) { out.push(await reserveDailyAttempt(r as never, 'x', '2026-12-14', 2, 10800)); r.gaps.clear(); }
    expect(out.map((o) => o.allowed)).toEqual([true, true, false, false]);
    expect(out[2].reason).toBe('cap');
  });
  it('the back-to-back burst is gone: 8 wakes 30 minutes apart run 1 attempt, not 8', async () => {
    const r = fakeRedis();
    const out = [];
    for (let i = 0; i < 8; i++) out.push((await reserveDailyAttempt(r as never, 'x', '2026-12-14', 8, 10800)).allowed);
    expect(out.filter(Boolean)).toHaveLength(1);
  });
});

describe('clearAttemptGap (E-wf-retry-gap-clear)', () => {
  it('after a success the gap is gone, so the next due run is not refused for the gap', async () => {
    const r = fakeRedis();
    expect((await reserveDailyAttempt(r as never, 'x', '2026-12-14', 8, 10800)).allowed).toBe(true);
    expect((await reserveDailyAttempt(r as never, 'x', '2026-12-14', 8, 10800)).reason).toBe('gap');
    expect(await clearAttemptGap(r as never, 'x')).toBe(true);
    expect((await reserveDailyAttempt(r as never, 'x', '2026-12-14', 8, 10800)).allowed).toBe(true);
  });
  it('uses the same key reserveDailyAttempt sets, and a Redis error is swallowed', async () => {
    const r = fakeRedis();
    await reserveDailyAttempt(r as never, 'x', '2026-12-14', 8, 10800);
    expect(r.gaps.has(attemptGapKey('x'))).toBe(true);
    expect(await clearAttemptGap(fakeRedis(true) as never, 'x')).toBe(false);
  });
});
