import { ChittorgarhIpoPageGone } from '../scrapers/nse-host-guard.js';

/**
 * One reader for the Chittorgarh detail pages of a cycle, shared by every fill step (R-group14 W1, W2): each page is
 * asked once, requests are spaced, and a site that stops answering costs a few timeouts, not the whole cycle.
 */

export const PAGE_PAUSE_MS = 1000;
export const MAX_FAILURES_IN_A_ROW = 3;
/** Time spent waiting on the site in one cycle. The scraper wakes every 30 minutes. */
export const PAGE_BUDGET_MS = 5 * 60 * 1000;

export type NotAskedReason = 'failures' | 'time-budget' | 'failed-this-cycle';

/** No request was made, so the IPO is neither read nor tried: a fill leaves every mark as it was. */
export class ChittorgarhPageNotAsked extends Error {
  constructor(readonly reason: NotAskedReason, url: string) {
    super(`Chittorgarh page not asked (${reason}): ${url}`);
    this.name = 'ChittorgarhPageNotAsked';
  }
}

export interface PageReaderSummary {
  requests: number;
  served: number;
  failed: number;
  notAsked: number;
  stopped: 'failures' | 'time-budget' | null;
  spentMs: number;
}

export interface PageReaderOptions {
  pauseMs?: number;
  maxFailuresInARow?: number;
  budgetMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  logger?: { warn(o: object, m: string): void };
}

/** The site answered and has no such page: that says nothing about the next one. */
export const pageMissing = (err: unknown): boolean =>
  err instanceof ChittorgarhIpoPageGone || /\bHTTP (404|410)\b/.test(err instanceof Error ? err.message : String(err));

export function createCyclePageReader(fetchHtml: (url: string) => Promise<string>, opts: PageReaderOptions = {}) {
  const pauseMs = opts.pauseMs ?? PAGE_PAUSE_MS;
  const maxFailures = opts.maxFailuresInARow ?? MAX_FAILURES_IN_A_ROW;
  const budgetMs = opts.budgetMs ?? PAGE_BUDGET_MS;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const held = new Map<string, string>();
  const failed = new Set<string>();
  const s: PageReaderSummary = { requests: 0, served: 0, failed: 0, notAsked: 0, stopped: null, spentMs: 0 };
  let inARow = 0;
  // Requests run one after another even if two callers ask at once.
  let queue: Promise<unknown> = Promise.resolve();

  const stop = (reason: 'failures' | 'time-budget') => {
    if (s.stopped) return;
    s.stopped = reason;
    opts.logger?.warn({ ...s }, 'chittorgarh pages: no more requests this cycle');
  };

  const read = async (url: string): Promise<string> => {
    const cached = held.get(url);
    if (cached !== undefined) {
      s.served++;
      return cached;
    }
    if (s.spentMs >= budgetMs) stop('time-budget');
    const refusal: NotAskedReason | null = failed.has(url) ? 'failed-this-cycle' : s.stopped;
    if (refusal) {
      s.notAsked++;
      throw new ChittorgarhPageNotAsked(refusal, url);
    }
    const started = now();
    if (s.requests > 0 && pauseMs > 0) await sleep(pauseMs);
    s.requests++;
    try {
      const html = await fetchHtml(url);
      held.set(url, html);
      inARow = 0;
      s.served++;
      return html;
    } catch (err) {
      failed.add(url);
      s.failed++;
      if (!pageMissing(err) && ++inARow >= maxFailures) stop('failures');
      throw err;
    } finally {
      s.spentMs += now() - started;
    }
  };

  return {
    fetchHtml(url: string): Promise<string> {
      const next = queue.then(() => read(url));
      queue = next.catch(() => undefined);
      return next;
    },
    summary: (): PageReaderSummary => ({ ...s }),
  };
}
