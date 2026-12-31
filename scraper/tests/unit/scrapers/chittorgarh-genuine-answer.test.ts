/** W2A-13 (requirement 2A.2): a Chittorgarh answer counts only from its own site and in the expected form. */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';

vi.mock('../../../src/utils/scraper-utils.js', async (original) => ({
  ...(await original<typeof import('../../../src/utils/scraper-utils.js')>()),
  retryWithExponentialBackoff: (fn: () => Promise<unknown>) => fn(),
}));

import { isAllowedChittorgarhUrl, chittorgarhFetch, nseFetch, bseFetch, ChittorgarhPartialReadError } from '../../../src/scrapers/nse-host-guard.js';
import { fetchChittorgarhAPI, scrapeChittorgarhIPOs } from '../../../src/scrapers/chittorgarh-scraper.js';
import { fetchChittorgarhDetailHtml } from '../../../src/scrapers/chittorgarh-detail-sector.js';
import { fetchChittorgarhListingRows } from '../../../src/scrapers/chittorgarh-listing-scraper.js';
import { fetchChittorgarhProspectusRows } from '../../../src/scrapers/chittorgarh-document-scraper.js';
import { createCyclePageReader } from '../../../src/services/chittorgarh-page-reader.js';
import { runListingPageFallback } from '../../../src/scrapers/listing-page-fallback.js';
import { makePromoterHoldingCheckDeps } from '../../../src/services/promoter-holding-check.js';

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`../../fixtures/${name}`, import.meta.url)), 'utf8');
const report82 = JSON.parse(fixture('chittorgarh/report82-live-2026-12-18.json')).rows.concat(
  JSON.parse(fixture('chittorgarh/report82-nse-sme-rows-2026-12-30.json')).rows
) as Record<string, string>[];
const report25 = JSON.parse(fixture('listing/report25-mainboard-2026-all-segment.json')).reportTableData as unknown[];
const HOME_PAGE = '<!DOCTYPE html><html><head><title>Chittorgarh</title><link rel="canonical" href="https://www.chittorgarh.com/"/></head><body></body></html>';
const BLOCK_PAGE = '<html><head><title>Attention Required!</title></head><body>Sorry, you have been blocked</body></html>';
const FY = [{ year: 2026, range: '2026-27' }];

const answer = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const redirectTo = (location: string) => new Response(null, { status: 307, headers: { location } });
const table = (rows: unknown) => ({ msg: '1', reportTableData: rows, totalRecords: String((rows as unknown[]).length) });
const NO_TABLE = { msg: '-1', error: 'No data found.' };

function serve(route: (url: string) => Response) {
  const seen: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    seen.push(String(url));
    return route(String(url));
  });
  return seen;
}

afterEach(() => vi.unstubAllGlobals());

describe('Chittorgarh addresses', () => {
  it.each(['https://www.chittorgarh.com/x', 'https://chittorgarh.com/x', 'https://webnodejs.chittorgarh.com/x'])('accepts %s', (url) =>
    expect(isAllowedChittorgarhUrl(url)).toBe(true)
  );

  it.each([
    'http://www.chittorgarh.com/x',
    'https://chittorgarh.com.example.net/x',
    'https://notchittorgarh.com/x',
    'https://www.chittorgarh.net/x',
    'https://example.net/?u=https://www.chittorgarh.com/',
    'not a url',
  ])('refuses %s', (url) => expect(isAllowedChittorgarhUrl(url)).toBe(false));

  it.each([
    ['report 82', () => fetchChittorgarhAPI(1, 7, 'all', 2026)],
    ['detail page', () => fetchChittorgarhDetailHtml('https://www.chittorgarh.com/ipo/a-ipo/1/')],
  ])('%s: a redirect to another host is refused before it is requested', async (_n, read) => {
    const seen = serve(() => redirectTo('https://example.net/block.html'));
    await expect(read()).rejects.toThrow(/Chittorgarh read refused/);
    expect(seen).toHaveLength(1);
  });

  it('follows a redirect that stays on Chittorgarh, and leaves the NSE and BSE guards as they were', async () => {
    const seen = serve((url) => (url.includes('/moved') ? answer('ok') : redirectTo('https://chittorgarh.com/moved')));
    await expect(chittorgarhFetch('https://www.chittorgarh.com/a')).resolves.toBeInstanceOf(Response);
    expect(seen).toHaveLength(2);
    await expect(nseFetch('https://www.chittorgarh.com/a')).rejects.toThrow(/NSE read refused/);
    await expect(bseFetch('https://www.chittorgarh.com/a')).rejects.toThrow(/BSE read refused/);
  });
});

describe('Chittorgarh detail page', () => {
  it.each([
    ['mainboard', 'chittorgarh-runwal-enterprises-detail-2026-10-02.html', 'runwal-enterprises-ipo/2298'],
    ['BSE SME', 'chittorgarh-paluck-technologies-detail.html', 'paluck-technologies-ipo/2702'],
    ['NSE SME', 'chittorgarh-conceptia-technologies-head-2026-12-30.html', 'conceptia-technologies-ipo/3330'],
  ])('reads the saved %s page', async (_segment, file, path) => {
    const saved = fixture(`chittorgarh/${file}`);
    const html = saved.includes('<table') ? saved : saved + fixture('chittorgarh/chittorgarh-conceptia-technologies-financials-2026-12-23.html');
    serve(() => answer(html));
    await expect(fetchChittorgarhDetailHtml(`https://www.chittorgarh.com/ipo/${path}/`)).resolves.toBe(html);
  });

  it.each([
    ['the list page a dead link lands on', fixture('chittorgarh/chittorgarh-dead-ipo-link-head-2026-12-30.html')],
    ['a home page', HOME_PAGE],
    ['a block page', BLOCK_PAGE],
    ['an empty body', ''],
    ["another IPO's page", fixture('chittorgarh/chittorgarh-conceptia-technologies-head-2026-12-30.html')],
  ])('%s is a failed read', async (_name, html) => {
    serve(() => answer(html));
    await expect(fetchChittorgarhDetailHtml('https://www.chittorgarh.com/ipo/runwal-enterprises-ipo/2298/')).rejects.toThrow(/not that IPO's detail page/);
  });
});

describe('Chittorgarh detail page without its tables', () => {
  it.each([
    ['mainboard', 'chittorgarh-runwal-enterprises-detail-2026-10-02.html', 'runwal-enterprises-ipo/2298'],
    ['BSE SME', 'chittorgarh-paluck-technologies-detail.html', 'paluck-technologies-ipo/2702'],
    ['NSE SME', 'chittorgarh-conceptia-technologies-head-2026-12-30.html', 'conceptia-technologies-ipo/3330'],
  ])('%s: is a failed read, so nothing is planned or cleared from it', async (_segment, file, path) => {
    const cut = fixture(`chittorgarh/${file}`).replace(/<table[\s\S]*?<\/table>/gi, '');
    serve(() => answer(cut));
    await expect(fetchChittorgarhDetailHtml(`https://www.chittorgarh.com/ipo/${path}/`)).rejects.toThrow(/no table/);
  });
});

describe('Chittorgarh reports', () => {
  it.each([
    ['no table', NO_TABLE],
    ['a table that is not a list', { msg: '1', reportTableData: null }],
    ['a home page', HOME_PAGE],
    ['an empty body', ''],
  ])('%s fails each report read', async (_name, body) => {
    serve(() => answer(body));
    await expect(fetchChittorgarhAPI(1, 7, 'all', 2026)).rejects.toThrow(/Chittorgarh report 82 answered with no/);
    await expect(fetchChittorgarhListingRows(FY)).rejects.toThrow(/listing report read failed/);
    await expect(fetchChittorgarhProspectusRows(FY)).rejects.toThrow(/prospectus report read failed/);
  });

  it('a genuine empty table reads as empty', async () => {
    serve(() => answer(table([])));
    await expect(fetchChittorgarhAPI(1, 7, 'all', 2026)).resolves.toMatchObject({ reportTableData: [] });
    await expect(fetchChittorgarhListingRows(FY)).resolves.toEqual([]);
    await expect(fetchChittorgarhProspectusRows(FY)).resolves.toEqual([]);
    const scraped = await scrapeChittorgarhIPOs();
    expect(scraped.ipos).toEqual([]);
    expect(scraped.readFailures).toBeUndefined();
  });

  it.each([
    ['mainboard', '/sme/'],
    ['SME', '/mainboard/'],
  ])('listing: a blocked half raises a failure that carries the %s rows', async (_answered, blocked) => {
    serve((url) => answer(url.includes(blocked) ? BLOCK_PAGE : table(report25)));
    const failure = await fetchChittorgarhListingRows(FY).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(ChittorgarhPartialReadError);
    expect((failure as Error).message).toMatch(/listing report read failed/);
    expect((failure as ChittorgarhPartialReadError<unknown>).rows.length).toBeGreaterThan(0);
  });

  it('prospectus: a blocked year raises a failure that carries the other year\'s rows', async () => {
    const row = {
      Company: '<a href="https://www.chittorgarh.com/ipo/a-ipo/1/">A Ltd IPO</a>',
      'Issuer Company': 'A Ltd',
      'Prospectus (pdf)': '<a href="https://www.sebi.gov.in/a.pdf">Prospectus</a>',
    };
    serve((url) => answer(url.includes('/2025-26/') ? BLOCK_PAGE : table([row])));
    const failure = await fetchChittorgarhProspectusRows([...FY, { year: 2025, range: '2025-26' }]).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(ChittorgarhPartialReadError);
    expect((failure as Error).message).toMatch(/prospectus report read failed/);
  });

  it('prospectus: does not ask report 29, which answers "No data found." for every year', async () => {
    const seen = serve((url) => answer(url.includes('/data-read/29/') ? NO_TABLE : table([])));
    await expect(fetchChittorgarhProspectusRows(FY)).resolves.toEqual([]);
    expect(seen.every((url) => url.includes('/data-read/20/'))).toBe(true);
  });

  it.each(['BSE, NSE', 'NSE SME', 'BSE SME'])('scrapes the saved %s row', async (listingAt) => {
    const rows = report82.filter((r) => r['Listing at'] === listingAt);
    expect(rows.length).toBeGreaterThan(0);
    serve(() => answer(table(rows)));
    const scraped = await scrapeChittorgarhIPOs();
    expect(scraped.ipos.length).toBeGreaterThan(0);
    expect(scraped.readFailures).toBeUndefined();
  });
});

describe('Chittorgarh IPO list (report 118, promoter holding check)', () => {
  const listed = (company: string) => {
    const deps = makePromoterHoldingCheckDeps({
      db: {} as never,
      redis: {} as never,
      fetchHtml: fetchChittorgarhDetailHtml,
      logger: { info: () => {}, warn: () => {} },
    });
    return deps.listedUrl({ companyName: company, openDate: '2026-12-01' } as never);
  };
  const rows = Array.from({ length: 10 }, (_, i) => ({ Company: `Filler ${i} Ltd`, '~urlrewrite_folder_name': `f${i}`, '~id': i + 1 }));

  it('refuses a redirect to another host before requesting it', async () => {
    const seen = serve(() => redirectTo('https://example.net/list'));
    await expect(listed('A Ltd')).rejects.toThrow(/Chittorgarh read refused/);
    expect(seen).toHaveLength(1);
  });

  it('a wrong-form page 2 is a failed read, not "IPO not listed"', async () => {
    serve((url) => answer(/\/118\/1\//.test(url) ? table(rows) : NO_TABLE));
    await expect(listed('On Page Two Ltd')).rejects.toThrow(/answered with no table/);
  });

  it('a genuine empty page 2 ends the list', async () => {
    serve((url) => answer(/\/118\/1\//.test(url) ? table(rows) : table([])));
    await expect(listed('Not There Ltd')).resolves.toBeNull();
  });
});

describe('listing page fallback', () => {
  it('dead IPO links do not stop the page reads', async () => {
    serve(() => answer(fixture('chittorgarh/chittorgarh-dead-ipo-link-head-2026-12-30.html')));
    const candidates = [1, 2, 3, 4, 5].map((i) => ({
      id: `id-${i}`,
      slug: `a-${i}`,
      companyName: `A ${i} Ltd`,
      verifierUrl: `https://www.chittorgarh.com/ipo/a-ipo/${i}/`,
    }));
    const result = await runListingPageFallback(candidates as never, new Map(), {
      fetchDetailHtml: fetchChittorgarhDetailHtml,
      pageIsOwn: async () => true,
      pageGapMs: 0,
    });
    expect(result.pagesRead).toBe(5);
    expect(result.unread).toEqual([]);
  });

  // Requirement 2A.2: only a refused, blocked or wrong-form answer counts towards the three-failure stop.
  const DEAD = fixture('chittorgarh/chittorgarh-dead-ipo-link-head-2026-12-30.html');
  const fallback = async (answers: Array<'good' | 'dead' | 'refused' | 'blocked' | 'home'>) => {
    serve((url) => {
      const kind = answers[Number(/\/(\d+)\/$/.exec(url)![1]) - 1];
      if (kind === 'refused') return answer('', 403);
      if (kind === 'blocked') return answer(BLOCK_PAGE);
      if (kind === 'home') return answer(HOME_PAGE);
      if (kind === 'dead') return answer(DEAD);
      return answer(`<link rel="canonical" href="${url}"/><table></table>`);
    });
    const candidates = answers.map((_, i) => ({
      id: `id-${i + 1}`,
      slug: `a-${i + 1}`,
      companyName: `A ${i + 1} Ltd`,
      verifierUrl: `https://www.chittorgarh.com/ipo/a-ipo/${i + 1}/`,
    }));
    return runListingPageFallback(candidates as never, new Map(), {
      fetchDetailHtml: fetchChittorgarhDetailHtml,
      pageIsOwn: async () => true,
      pageGapMs: 0,
    });
  };

  it('reads every good page after three dead links, and names each dead one', async () => {
    const result = await fallback(['dead', 'dead', 'dead', 'good', 'good']);
    expect(result.pagesRead).toBe(5);
    expect(result.unread).toEqual([]);
    expect(result.skipped['page-fetch-failed']).toEqual(['A 1 Ltd', 'A 2 Ltd', 'A 3 Ltd']);
    expect(result.skipped['page-no-trading-block']).toEqual(['A 4 Ltd', 'A 5 Ltd']);
    expect(result.records).toEqual([]);
  });

  it.each(['refused', 'blocked', 'home'] as const)('stops after three %s answers in a row', async (kind) => {
    const result = await fallback([kind, kind, kind, 'good']);
    expect(result.pagesRead).toBe(3);
    expect(result.unread).toEqual(['A 4 Ltd']);
  });

  it('counts the bad answers of a mix and not its dead links', async () => {
    const result = await fallback(['refused', 'dead', 'blocked', 'dead', 'home', 'good']);
    expect(result.pagesRead).toBe(5);
    expect(result.unread).toEqual(['A 6 Ltd']);
  });
});

describe('Chittorgarh page reader', () => {
  const reading = async (html: string) => {
    serve(() => answer(html));
    const reader = createCyclePageReader(fetchChittorgarhDetailHtml, { pauseMs: 0 });
    for (const id of [1, 2, 3]) await reader.fetchHtml(`https://www.chittorgarh.com/ipo/a-ipo/${id}/`).catch(() => {});
    return reader.summary().stopped;
  };

  it('three dead IPO links do not stop the cycle', async () => {
    await expect(reading(fixture('chittorgarh/chittorgarh-dead-ipo-link-head-2026-12-30.html'))).resolves.toBeNull();
  });

  it('three block pages still stop it', async () => {
    await expect(reading(BLOCK_PAGE)).resolves.toBe('failures');
  });
});

const create = vi.fn().mockResolvedValue({});
const upsertIPO = vi.fn(async () => 'id-1');
vi.mock('@ipodhan/shared', () => ({
  db: {},
  getRedisClient: () => ({}),
  IPORepository: vi.fn().mockImplementation(() => ({})),
  SubscriptionRepository: vi.fn().mockImplementation(() => ({})),
  ScraperLogRepository: vi.fn().mockImplementation(() => ({ create, getRecentLogs: vi.fn().mockResolvedValue([]) })),
  FieldSourcesRepository: vi.fn().mockImplementation(() => ({})),
  DataConflictsRepository: vi.fn().mockImplementation(() => ({})),
  createFieldProtectionService: vi.fn().mockReturnValue({ isIPOLocked: vi.fn().mockResolvedValue(false) }),
  resolveIpoRow: vi.fn().mockResolvedValue(null),
}));
vi.mock('../../../src/services/data-persister.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/services/data-persister.js')>()),
  upsertIPO: (...a: unknown[]) => upsertIPO(...(a as [])),
}));
vi.mock('../../../src/scheduler/cache-invalidator.js', () => ({
  CacheInvalidator: vi.fn().mockImplementation(() => ({ invalidateAfterScrape: vi.fn() })),
}));
vi.mock('../../../src/services/scraper-metrics-tracker.js', () => ({
  ScraperMetricsTracker: vi.fn().mockImplementation(() => ({
    recordSuccess: vi.fn(),
    recordFailure: vi.fn(),
    recordZeroYieldCycle: vi.fn().mockResolvedValue(0),
    shouldSendAlert: vi.fn().mockResolvedValue({ sendAlert: false }),
    getMetrics: vi.fn().mockResolvedValue({ rate: 50 }),
    getConsecutiveFailures: vi.fn().mockResolvedValue(1),
    markAlertSent: vi.fn(),
  })),
}));
vi.mock('../../../src/services/alerting-service.js', () => ({
  AlertingService: vi.fn().mockImplementation(() => ({ getRecentErrors: vi.fn().mockReturnValue([]), sendAlert: vi.fn() })),
}));

describe('Chittorgarh run record', () => {
  beforeEach(() => vi.clearAllMocks());
  const run = async () => {
    const { ChittorgarhScraperOrchestratorV2 } = await import('../../../src/scrapers/chittorgarh-orchestrator-v2.js');
    return new ChittorgarhScraperOrchestratorV2().run();
  };
  const logged = () => create.mock.calls.at(-1)![0];

  it.each([
    ['a refused answer', () => redirectTo('https://example.net/')],
    ['an answer with no table', () => answer(NO_TABLE)],
  ])('%s is FAILURE and writes nothing', async (_name, respond) => {
    serve(respond);
    expect((await run()).success).toBe(false);
    expect(logged()).toMatchObject({ status: 'FAILURE', recordsReturned: 0 });
    expect(logged().errorMessage).toMatch(/read failed/);
    expect(upsertIPO).not.toHaveBeenCalled();
  });

  it('a genuine empty list is SUCCESS', async () => {
    serve(() => answer(table([])));
    await run();
    expect(logged()).toMatchObject({ status: 'SUCCESS', recordsReturned: 0 });
  });
});
