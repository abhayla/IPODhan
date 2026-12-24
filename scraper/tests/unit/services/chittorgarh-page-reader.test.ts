// Five fill steps read the same Chittorgarh detail pages in one cycle (R-group14 W1, W2).
import { describe, expect, it, vi } from 'vitest';
import { createCyclePageReader, ChittorgarhPageNotAsked } from '../../../src/services/chittorgarh-page-reader.js';
import { runIssuerContactFillJob, type IssuerContactFillDeps } from '../../../src/services/chittorgarh-issuer-contact-fill.js';
import { runIssueStructureFillJob, type StructureFillDeps } from '../../../src/services/chittorgarh-issue-structure-fill.js';
import { runChittorgarhValueFill, type ValueFillDeps } from '../../../src/services/chittorgarh-value-fill.js';
import { runChittorgarhOfferFill, type OfferFillDeps } from '../../../src/services/chittorgarh-offer-fill.js';
import { runKpiPeriodFill } from '../../../src/services/kpi-period-fill.js';

const logger = { info: vi.fn(), warn: vi.fn() };

function clocked(page: (url: string) => Promise<string>, opts: Record<string, number> = {}) {
  let t = 0;
  const asked: Array<{ url: string; at: number }> = [];
  const reader = createCyclePageReader(
    async (url) => {
      asked.push({ url, at: t });
      return page(url);
    },
    { now: () => t, sleep: async (ms) => void (t += ms), logger, ...opts }
  );
  return { reader, asked, tick: (ms: number) => void (t += ms) };
}

const timeout = async () => {
  throw new Error('The operation was aborted due to timeout');
};

describe('one shared page read per cycle', () => {
  it('asks the site once for a page that several fills want', async () => {
    const h = clocked(async (u) => `page ${u}`);
    expect(await h.reader.fetchHtml('a')).toBe('page a');
    expect(await h.reader.fetchHtml('a')).toBe('page a');
    await h.reader.fetchHtml('b');
    expect(h.asked.map((x) => x.url)).toEqual(['a', 'b']);
    expect(h.reader.summary()).toMatchObject({ requests: 2, served: 3, failed: 0 });
  });

  it('pauses between requests, and not before a page already held', async () => {
    const h = clocked(async () => 'x', { pauseMs: 1000 });
    await h.reader.fetchHtml('a');
    await h.reader.fetchHtml('a');
    await h.reader.fetchHtml('b');
    expect(h.asked.map((x) => x.at)).toEqual([0, 1000]);
  });

  it('stops asking after three failures in a row, and still serves held pages', async () => {
    const h = clocked(async (u) => (u === 'ok' ? 'x' : timeout()));
    await h.reader.fetchHtml('ok');
    for (const u of ['a', 'b', 'c']) await expect(h.reader.fetchHtml(u)).rejects.toThrow('timeout');
    await expect(h.reader.fetchHtml('d')).rejects.toBeInstanceOf(ChittorgarhPageNotAsked);
    expect(await h.reader.fetchHtml('ok')).toBe('x');
    expect(h.asked).toHaveLength(4);
  });

  it('a success in between resets the count, and a 404 is an answer, not an outage', async () => {
    const h = clocked(async (u) => {
      if (u.startsWith('gone')) throw new Error('Chittorgarh detail u HTTP 404');
      return u.startsWith('ok') ? 'x' : timeout();
    });
    for (const u of ['a', 'b', 'ok', 'c', 'd', 'gone1', 'gone2', 'gone3', 'ok2']) await h.reader.fetchHtml(u).catch(() => undefined);
    expect(h.asked).toHaveLength(9);
  });

  it('asks a failed page only once in the cycle', async () => {
    const h = clocked(timeout);
    await expect(h.reader.fetchHtml('a')).rejects.toThrow('timeout');
    await expect(h.reader.fetchHtml('a')).rejects.toBeInstanceOf(ChittorgarhPageNotAsked);
    expect(h.asked).toHaveLength(1);
  });

  it('stops asking once the time budget for the step is spent', async () => {
    let tick: (ms: number) => void = () => undefined;
    const h = clocked(async () => (tick(20_000), 'x'), { budgetMs: 50_000, pauseMs: 0 });
    tick = h.tick;
    for (const u of ['a', 'b', 'c']) await h.reader.fetchHtml(u);
    await expect(h.reader.fetchHtml('d')).rejects.toBeInstanceOf(ChittorgarhPageNotAsked);
    expect(h.asked).toHaveLength(3);
  });
});

/** A site that was never asked: what every fill sees after the reader has stopped. */
const notAsked = async (): Promise<string> => {
  throw new ChittorgarhPageNotAsked('failures', 'u');
};

describe('a page that was never asked for is left exactly as it was', () => {
  const row = { id: 'i', ipoId: 'i', slug: 's', companyName: 'X Ltd', verifierUrl: 'u', live: true, current: true, status: 'OPEN', closeDate: null };

  it('issuer contact fill: no tried mark, not counted', async () => {
    const markTried = vi.fn(async () => undefined);
    const s = await runIssuerContactFillJob({
      loadCandidates: async () => [{ ...row, blank: ['companyCity'] }],
      lastTriedAt: async () => null, markTried, fetchHtml: notAsked, logger,
    } as unknown as IssuerContactFillDeps);
    expect(markTried).not.toHaveBeenCalled();
    expect(s).toMatchObject({ read: 0, failed: [] });
  });

  it('issue structure fill: no tried mark, not counted', async () => {
    const markTried = vi.fn(async () => undefined);
    const s = await runIssueStructureFillJob({
      loadCandidates: async () => [row], lastTriedAt: async () => null, markTried, fetchHtml: notAsked, logger,
    } as unknown as StructureFillDeps);
    expect(markTried).not.toHaveBeenCalled();
    expect(s).toMatchObject({ read: 0, failed: [] });
  });

  it('value, offer and KPI fills: no memo, no stamp', async () => {
    const markRead = vi.fn(async () => undefined);
    const save = vi.fn(async () => []);
    const value = await runChittorgarhValueFill({ loadCandidates: async () => [row], lastRead: async () => null, markRead, fetchHtml: notAsked, logger } as unknown as ValueFillDeps);
    const offer = await runChittorgarhOfferFill({ loadCandidates: async () => [row], recentlyRead: async () => false, markRead, fetchHtml: notAsked, logger } as unknown as OfferFillDeps);
    const kpi = await runKpiPeriodFill({
      loadCandidates: async () => [{ ...row, stored: { roe: { value: 1, source: null } }, periods: null }],
      fetchHtml: notAsked, pageIsOwn: async () => true, save, logger,
    });
    expect(markRead).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    for (const s of [value, offer, kpi]) expect(s).toMatchObject({ read: 0, failed: [] });
  });
});

describe('a failed read is not a read', () => {
  const HOUR = 3_600_000;

  async function runTwice(kind: 'contact' | 'structure') {
    let now = Date.parse('2026-12-23T00:00:00Z');
    const tried = new Map<string, number>();
    const asked: number[] = [];
    const deps = {
      loadCandidates: async () => [{ id: 'i', slug: 's', companyName: 'X Ltd', verifierUrl: 'u', blank: ['companyCity'], live: true }],
      lastTriedAt: async (id: string) => tried.get(id) ?? null,
      markTried: async (id: string, at: number) => void tried.set(id, at),
      fetchHtml: async (): Promise<string> => (asked.push(now), timeout()),
      now: () => now,
      logger,
    };
    const run = () =>
      kind === 'contact'
        ? runIssuerContactFillJob(deps as unknown as IssuerContactFillDeps)
        : runIssueStructureFillJob(deps as unknown as StructureFillDeps);
    await run();
    now += 3 * HOUR;
    await run();
    return asked.length;
  }

  it('contact fill: a row read weekly is also asked again within hours after a failed read', async () => {
    let now = Date.parse('2026-12-23T00:00:00Z');
    const tried = new Map<string, number>();
    let asked = 0;
    const deps = {
      loadCandidates: async () => [{ id: 'i', slug: 's', companyName: 'X Ltd', verifierUrl: 'u', blank: ['companyCity'], live: false }],
      lastTriedAt: async (id: string) => tried.get(id) ?? null,
      markTried: async (id: string, at: number) => void tried.set(id, at),
      fetchHtml: async (): Promise<string> => (asked++, timeout()),
      now: () => now,
      logger,
    } as unknown as IssuerContactFillDeps;
    await runIssuerContactFillJob(deps);
    now += 3 * HOUR;
    await runIssuerContactFillJob(deps);
    expect(asked).toBe(2);
  });

  it.each(['contact', 'structure'] as const)('%s fill asks again within hours, not after the re-read window', async (kind) => {
    expect(await runTwice(kind)).toBe(2);
  });
});
