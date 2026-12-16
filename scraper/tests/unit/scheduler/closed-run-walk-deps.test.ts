import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRunScopedWalkDeps } from '../../../src/scheduler/closed-run-walk-deps.js';

describe('createRunScopedWalkDeps (E-closed-walk-cost)', () => {
  it('builds once across ten walks of one run', () => {
    const build = vi.fn(() => ({ board: {} }));
    const get = createRunScopedWalkDeps(build);
    const first = get();
    for (let i = 0; i < 9; i++) expect(get()).toBe(first);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('a second run gets a fresh build', () => {
    const build = vi.fn(() => ({}));
    const a = createRunScopedWalkDeps(build)();
    const b = createRunScopedWalkDeps(build)();
    expect(a).not.toBe(b);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('does not cache a build that threw, the next walk retries it', () => {
    let calls = 0;
    const get = createRunScopedWalkDeps(() => {
      calls++;
      if (calls === 1) throw new Error('redis down');
      return { ok: true };
    });
    expect(() => get()).toThrow('redis down');
    expect(get()).toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it('index.ts never calls buildClosedIpoWalkDeps() per IPO, only through the run provider', () => {
    const src = readFileSync(new URL('../../../src/index.ts', import.meta.url), 'utf8');
    const direct = src.split('\n').filter((l) => /buildClosedIpoWalkDeps\(\)/.test(l) && !l.trim().startsWith('function buildClosedIpoWalkDeps'));
    expect(direct).toEqual([]);
    expect(src).toMatch(/closedRunWalkDeps = createRunScopedWalkDeps\(buildClosedIpoWalkDeps\)/);
  });
});
