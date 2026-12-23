// E-listed-sync-retry-rules: the daily listed-exchange sync runs once a day whatever its result, with the identity
// rules an admin edited.
import { describe, it, expect, vi } from 'vitest';
import { DEFAULT_IDENTITY_RULES } from '@ipodhan/shared/write-path';
import { runDailyListedExchangeSync } from '../../../src/scheduler/listed-exchange-step.js';

function fakeRedis() {
  const counts = new Map<string, number>();
  return { incr: async (k: string) => { const v = (counts.get(k) ?? 0) + 1; counts.set(k, v); return v; }, expire: async () => 1 };
}

const RULES = { ...DEFAULT_IDENTITY_RULES, 'link.name_min': 0.97 };
const RESULT = { candidates: 1, changed: [], held: [], failed: [] as string[], unlisted: [] };

function deps(sync: ReturnType<typeof vi.fn>, redis = fakeRedis()) {
  const errors: string[] = [];
  return {
    errors,
    args: {
      db: {} as never, redis: redis as never, today: '2026-12-24',
      fetchLists: vi.fn(async () => ({}) as never),
      loadRules: vi.fn(async () => RULES),
      sync: sync as never,
      notify: vi.fn(),
      runStep: async (_l: string, fn: () => Promise<{ success?: boolean; errors?: string[] } | void>) => {
        try {
          const r = await fn();
          if (r && r.success === false) { errors.push(...(r.errors ?? [])); return false; }
          return true;
        } catch (e) { errors.push((e as Error).message); return false; }
      },
    },
  };
}

describe('runDailyListedExchangeSync', () => {
  it('passes the stored identity rules to the sync and reports success', async () => {
    const sync = vi.fn(async () => RESULT);
    const d = deps(sync);
    expect(await runDailyListedExchangeSync(d.args)).toBe(true);
    expect(sync.mock.calls[0]).toEqual([d.args.db, d.args.redis, {}, { rules: RULES }]);
  });

  it.each([
    ['a failed row', async () => ({ ...RESULT, failed: ['x: boom'] })],
    ['an over-limit run', async () => ({ ...RESULT, aborted: 40 })],
    ['a thrown error', async () => { throw new Error('NSE list gave 0 rows'); }],
  ])('does not run again the same day after %s', async (_n, impl) => {
    const sync = vi.fn(impl as () => Promise<typeof RESULT>);
    const d = deps(sync);
    expect(await runDailyListedExchangeSync(d.args)).toBe(false);
    const errorsAfterFirst = d.errors.length;
    expect(await runDailyListedExchangeSync(d.args)).toBe(false);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(d.args.fetchLists).toHaveBeenCalledTimes(1);
    expect(d.errors).toHaveLength(errorsAfterFirst); // a refused wake is not a new failure
  });

  it('runs again the next IST day', async () => {
    const sync = vi.fn(async () => ({ ...RESULT, aborted: 40 }));
    const d = deps(sync);
    await runDailyListedExchangeSync(d.args);
    await runDailyListedExchangeSync({ ...d.args, today: '2026-12-25' });
    expect(sync).toHaveBeenCalledTimes(2);
  });
});
