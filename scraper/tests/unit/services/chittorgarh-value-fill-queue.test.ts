// The value fill reaches every candidate: a memo that expired between cycles re-read the same 25 (D94 rollout).
import { describe, expect, it } from 'vitest';
import { runChittorgarhValueFill, type ValueFillCandidate, type ValueFillDeps, type ValueFillRead } from '../../../src/services/chittorgarh-value-fill.js';

const HOUR = 3_600_000;

function harness(current: number, closed: number) {
  let now = 0;
  const reads = new Map<string, ValueFillRead>();
  let cycle: string[] = [];
  const candidates: ValueFillCandidate[] = [...Array(current + closed)].map((_, i) => ({
    ipoId: `id-${i}`, slug: `${i < current ? 'open' : 'closed'}-${i}`, companyName: 'X Ltd', verifierUrl: `u${i}`, current: i < current,
  }));
  const deps: ValueFillDeps = {
    loadCandidates: async () => candidates,
    lastRead: async (id) => reads.get(id) ?? null,
    markRead: async (id, seconds) => void reads.set(id, { readAt: now, dueAt: now + seconds * 1000 }),
    now: () => now,
    fetchHtml: async (url) => {
      cycle.push(candidates.find((c) => c.verifierUrl === url)!.slug);
      return '<html></html>';
    },
    pageIsOwn: async () => false,
    loadStored: async () => { throw new Error('not reached'); },
    write: async () => true,
    logger: { info: () => undefined, warn: () => undefined },
  };
  return {
    async run(afterHours: number) {
      now += afterHours * HOUR;
      cycle = [];
      await runChittorgarhValueFill(deps);
      return cycle;
    },
  };
}

describe('value fill queue', () => {
  it('reads the IPOs not yet read before re-reading others, though every memo is due again', async () => {
    const h = harness(5, 51);
    const first = await h.run(0);
    const second = await h.run(8);
    const third = await h.run(8);
    expect([first.length, second.length, third.length]).toEqual([25, 25, 25]);
    // Open and upcoming are read every cycle, first.
    for (const cycle of [first, second, third]) expect(cycle.slice(0, 5).every((s) => s.startsWith('open'))).toBe(true);
    expect(new Set([...first, ...second, ...third]).size).toBe(56);
  });

  it('then re-reads the oldest first, and leaves one read under six hours ago alone', async () => {
    const h = harness(0, 30);
    const first = await h.run(0);
    const second = await h.run(1);
    expect(second).toHaveLength(5);
    expect(second.some((s) => first.includes(s))).toBe(false);
    const third = await h.run(8);
    expect(third).toEqual(first);
  });
});

describe('value fill queue: older unproven figures (OD-309)', () => {
  it('reads them on their own budget, so the window IPOs cannot starve them', async () => {
    const read: string[] = [];
    const candidates: ValueFillCandidate[] = [...Array(70)].map((_, i) => ({
      ipoId: `id-${i}`, slug: `${i < 40 ? 'window' : 'older'}-${i}`, companyName: 'X Ltd', verifierUrl: `u${i}`,
      current: false, backlog: i >= 40,
    }));
    await runChittorgarhValueFill({
      loadCandidates: async () => candidates,
      lastRead: async () => null,
      markRead: async () => undefined,
      fetchHtml: async (url) => (read.push(candidates.find((c) => c.verifierUrl === url)!.slug), '<html></html>'),
      pageIsOwn: async () => false,
      loadStored: async () => { throw new Error('not reached'); },
      write: async () => true,
      logger: { info: () => undefined, warn: () => undefined },
    });
    expect(read.filter((s) => s.startsWith('window'))).toHaveLength(25);
    expect(read.filter((s) => s.startsWith('older'))).toHaveLength(10);
  });

  it('reads each older IPO once, so the backlog drains', async () => {
    let now = 0;
    const reads = new Map<string, ValueFillRead>();
    let cycle: string[] = [];
    const candidates: ValueFillCandidate[] = [...Array(23)].map((_, i) => ({
      ipoId: `id-${i}`, slug: `older-${i}`, companyName: 'X Ltd', verifierUrl: `u${i}`, current: false, backlog: true,
    }));
    const sizes: number[] = [];
    for (let c = 0; c < 4; c++) {
      cycle = [];
      await runChittorgarhValueFill({
        loadCandidates: async () => candidates,
        lastRead: async (id) => reads.get(id) ?? null,
        markRead: async (id, seconds) => void reads.set(id, { readAt: now, dueAt: now + seconds * 1000 }),
        now: () => now,
        fetchHtml: async (url) => (cycle.push(url), '<html></html>'),
        pageIsOwn: async () => false,
        loadStored: async () => { throw new Error('not reached'); },
        write: async () => true,
        logger: { info: () => undefined, warn: () => undefined },
      });
      sizes.push(cycle.length);
      now += 8 * HOUR;
    }
    expect(sizes).toEqual([10, 10, 3, 0]);
  });

  it('reads a never-read IPO whose table may be empty before the others, once', async () => {
    const candidates = [
      { ipoId: 'open', slug: 'open', companyName: 'A', verifierUrl: 'u1', current: true },
      { ipoId: 'empty', slug: 'empty', companyName: 'B', verifierUrl: 'u2', current: false, noTable: true },
    ];
    const reads = new Map<string, { readAt: number; dueAt: number }>();
    let now = 1_000_000;
    const order: string[] = [];
    const cycle = () =>
      runChittorgarhValueFill(
        {
          loadCandidates: async () => candidates,
          lastRead: async (id) => reads.get(id) ?? null,
          markRead: async (id, seconds) => void reads.set(id, { readAt: now, dueAt: now + seconds * 1000 }),
          now: () => now,
          fetchHtml: async (url) => (order.push(url), '<html></html>'),
          pageIsOwn: async () => false,
          loadStored: async () => { throw new Error('not reached'); },
          write: async () => true,
          logger: { info: () => undefined, warn: () => undefined },
        },
        1
      );
    await cycle();
    now += 8 * HOUR;
    await cycle();
    now += 8 * HOUR;
    await cycle();
    // The empty one first; then the never-read open one; then the older read, by the usual order.
    expect(order).toEqual(['u2', 'u1', 'u1']);
  });
});

describe('value fill queue: a postponed IPO that comes back (OD-309)', () => {
  it('is read at once, not when its 90-day backlog mark ends', async () => {
    let now = 0;
    let backlog = true;
    const reads = new Map<string, ValueFillRead>();
    let cycle: string[] = [];
    const run = async () => {
      cycle = [];
      await runChittorgarhValueFill({
        loadCandidates: async () => [{ ipoId: 'id-1', slug: 'back-1', companyName: 'X Ltd', verifierUrl: 'u1', current: !backlog, backlog }],
        lastRead: async (id) => reads.get(id) ?? null,
        markRead: async (id, seconds) => void reads.set(id, { readAt: now, dueAt: now + seconds * 1000 }),
        now: () => now,
        fetchHtml: async (url) => (cycle.push(url), '<html></html>'),
        pageIsOwn: async () => false,
        loadStored: async () => { throw new Error('not reached'); },
        write: async () => true,
        logger: { info: () => undefined, warn: () => undefined },
      });
      return cycle.length;
    };
    expect(await run()).toBe(1);
    now += 10 * 24 * HOUR;
    expect(await run()).toBe(0);
    backlog = false;
    expect(await run()).toBe(1);
    now += HOUR;
    expect(await run()).toBe(0);
  });
});
