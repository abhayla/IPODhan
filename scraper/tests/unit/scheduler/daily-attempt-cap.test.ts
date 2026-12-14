import { describe, it, expect } from 'vitest';
import { reserveDailyAttempt } from '../../../src/scheduler/daily-attempt-cap.js';

function fakeRedis(failing = false) {
  const store = new Map<string, number>();
  const expires: string[] = [];
  return {
    store, expires,
    incr: async (k: string) => { if (failing) throw new Error('down'); const v = (store.get(k) ?? 0) + 1; store.set(k, v); return v; },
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
});
