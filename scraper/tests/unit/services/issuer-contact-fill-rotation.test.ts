// The issuer contact fill runs behind a step that fires about once a day and reads at most 25 pages a run.
// These drive the real job and the real dependency wiring (fake database, Redis with real expiry, fake pages).
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  runIssuerContactFillJob,
  makeIssuerContactJobDeps,
} from '../../../src/services/chittorgarh-issuer-contact-fill.js';

const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse('2026-12-23T00:30:00Z');
const url = (slug: string) => `https://www.chittorgarh.com/ipo/${slug}/1/`;
const rows = (prefix: string, n: number, live: boolean) =>
  Array.from({ length: n }, (_, i) => ({
    id: `${prefix}${i}`, slug: `${prefix}${i}`, companyName: `${prefix}${i} Limited`, verifierUrl: url(`${prefix}${i}`), live,
  }));

/** One job run per day; returns the slugs whose page was asked for on each run. */
async function runDays(all: ReturnType<typeof rows>, days: number, page: () => Promise<string>, gapMs = DAY + 60_000) {
  vi.useFakeTimers();
  const store = new Map<string, { value: string; expires: number }>();
  const redis = {
    get: async (k: string) => { const e = store.get(k); return e && e.expires > Date.now() ? e.value : null; },
    set: async (k: string, v: string, _mode: 'EX', ttl: number) => void store.set(k, { value: v, expires: Date.now() + ttl * 1000 }),
  };
  const fetched: string[][] = [];
  const deps = makeIssuerContactJobDeps({
    db: { execute: async () => ({ rows: all }), transaction: async () => { throw new Error('no write expected'); } },
    filterPatchUnderHold: async () => ({ patch: {}, hold: null }),
    insertDetailsRowIfMissing: async () => false,
    fieldSources: { trackFieldUpdate: async () => undefined },
    redis,
    fetchHtml: async (u) => { fetched[fetched.length - 1].push(u.split('/')[4]); return page(); },
    logger: { info: () => {}, warn: () => {} },
  });
  for (let day = 0; day < days; day++) {
    vi.setSystemTime(START + day * gapMs);
    fetched.push([]);
    await runIssuerContactFillJob(deps);
  }
  return fetched;
}

const dead = async () => { throw new Error('HTTP 503'); };
const empty = async () => '<html>nothing</html>';

describe('issuer contact fill: rows that keep failing cannot hold the cap', () => {
  afterEach(() => { vi.useRealTimers(); });

  it.each([['failed', dead], ['empty', empty]])('reaches every row in turn when each page is %s', async (_n, page) => {
    const runs = await runDays(rows('c', 60, false), 3, page);
    expect(runs.map((r) => r.length)).toEqual([25, 25, 25]);
    expect(new Set(runs.flat()).size).toBe(60);
  });

  it('keeps five reads a run for other issues while open and upcoming ones lead', async () => {
    const runs = await runDays([...rows('live', 30, true), ...rows('closed', 10, false)], 2, empty);
    for (const run of runs) expect(run.filter((s) => s.startsWith('closed'))).toHaveLength(5);
    expect(new Set(runs.flat().filter((s) => s.startsWith('closed'))).size).toBe(10);
    expect(new Set(runs.flat().filter((s) => s.startsWith('live'))).size).toBe(30);
  });

  it('reads rows with no industry ahead of rows that lack only contact details', async () => {
    const noSector = rows('sector', 40, false).map((r) => ({ ...r, sec: true, a: false, c: false, s: false, p: false, ph: false, e: false }));
    const contactOnly = rows('contact', 40, false).map((r) => ({ ...r, sec: false }));
    const [first] = await runDays([...contactOnly, ...noSector], 1, empty);
    expect(first.filter((s) => s.startsWith('sector'))).toHaveLength(20);
    expect(first.filter((s) => s.startsWith('contact'))).toHaveLength(5);
  });

  it('does not read a page twice on a second wake the same day', async () => {
    const runs = await runDays(rows('c', 3, false), 2, empty, 30 * 60_000);
    expect(runs.map((r) => r.length)).toEqual([3, 0]);
  });
});
