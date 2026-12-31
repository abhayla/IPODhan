/**
 * Row E-nse-host-redirect. www.nseindia.com answers 301 to www.nseindia.in, so
 * every read is served here through that redirect, with saved real answers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  fetchAllIPOs,
  fetchCurrentIssueList,
  fetchCurrentIPOs,
  fetchConsolidatedSubscription,
  fetchNSEIPODetailPayload,
  fetchNseSymbolQuoteRaw,
  resetNseSessionForTests,
} from '../../../src/scrapers/nse-api-client.js';
import { isAllowedNseUrl, nseFetch } from '../../../src/scrapers/nse-host-guard.js';
import { fetchDailyFile } from '../../../src/scrapers/exchange-daily-file.js';
import { fetchNseActions } from '../../../src/scrapers/share-action-source.js';
import { fetchNseTrustMasterRows } from '../../../src/scrapers/nse-equity-master.js';
import { defaultFetcher } from '../../../src/services/document-discovery-runner.js';

const fixture = (name: string): string => readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), 'utf8');
const LIST = fixture('nse/all-upcoming-issues.live-2026-10-03.json');
const CURRENT = fixture('nse/ipo-current-issue.live-2026-10-03.json');
const BIDS = fixture('nse/ipo-active-category-AUGMONT.live-2026-08-22.json');
const DETAIL = fixture('nse/ipo-detail-MONEYVIEW.live-2026-10-03.json');
const QUOTE: string = JSON.parse(fixture('post-listing-price/live-quotes-2026-09-24.json')).responses['nse-CSM-EQ-200'];

const calls: Array<{ url: URL; headers: Headers; redirect?: string }> = [];
let answer: (url: URL) => Response;

const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
const redirect = (location: string) => new Response(null, { status: 301, headers: { location } });

/** com answers 301 to the same path on www.nseindia.in, which serves `body`. */
const movedToIn = (body: string) => (url: URL) =>
  url.hostname === 'www.nseindia.com' ? redirect(`https://www.nseindia.in${url.pathname}${url.search}`) : json(body);

beforeEach(() => {
  calls.length = 0;
  resetNseSessionForTests();
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    calls.push({ url, headers: new Headers(init.headers), redirect: init.redirect });
    return answer(url);
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('accepted NSE addresses', () => {
  it.each(['https://www.nseindia.com/x', 'https://nseindia.com/', 'https://nsearchives.nseindia.com/a.zip', 'https://www.nseindia.in/api/x', 'https://nseindia.in/'])(
    'accepts %s', (url) => expect(isAllowedNseUrl(url)).toBe(true));
  it.each(['https://nseindia.com.example.org/', 'https://evilnseindia.com/', 'https://api.nseindia.in/', 'http://www.nseindia.com/', 'not a url'])(
    'refuses %s', (url) => expect(isAllowedNseUrl(url)).toBe(false));

  it('refuses a redirect to another host without requesting it', async () => {
    answer = () => redirect('https://nse-mirror.example.org/api/ipo-current-issue');
    await expect(nseFetch('https://www.nseindia.com/api/ipo-current-issue')).rejects.toThrow(/refused: https:\/\/nse-mirror\.example\.org/);
    expect(calls.map((c) => c.url.hostname)).toEqual(['www.nseindia.com']);
  });

  it('drops the cookie on the cross-host hop, as native fetch does', async () => {
    answer = movedToIn('[]');
    await nseFetch('https://www.nseindia.com/api/a', { headers: { Cookie: 'nsit=1', 'User-Agent': 'x' } });
    expect(calls[1].url.href).toBe('https://www.nseindia.in/api/a');
    expect(calls[1].headers.get('cookie')).toBeNull();
    expect(calls[1].headers.get('user-agent')).toBe('x');
  });
});

describe('reads that work today, served through the redirect', () => {
  it('issue list', async () => {
    answer = movedToIn(LIST);
    expect((await fetchAllIPOs('ipo')).ipos).toHaveLength(JSON.parse(LIST).length);
    resetNseSessionForTests();
    answer = movedToIn(CURRENT);
    expect(await fetchCurrentIssueList()).toHaveLength(JSON.parse(CURRENT).length);
  }, 15_000);

  it('bidding figures', async () => {
    answer = movedToIn(BIDS);
    const sub = await fetchConsolidatedSubscription('AUGMONT', 'Augmont');
    expect(sub?.totalSubscription).toBeGreaterThan(0);
  }, 15_000);

  it('documents (ipo-detail)', async () => {
    answer = movedToIn(DETAIL);
    expect(await fetchNSEIPODetailPayload('MONEYVIEW', 'EQ')).toEqual(JSON.parse(DETAIL));
    const got = await defaultFetcher('https://www.nseindia.com/api/ipo-detail?symbol=MONEYVIEW', { timeoutMs: 5000, headers: {} } as never);
    expect(got.status).toBe(200);
    expect(calls.at(-1)?.url.href).toBe('https://www.nseindia.in/api/ipo-detail?symbol=MONEYVIEW');
  }, 15_000);

  it('prices', async () => {
    answer = movedToIn(QUOTE);
    expect(await fetchNseSymbolQuoteRaw('CSM', 'EQ')).toEqual({ status: 200, body: QUOTE });
  }, 15_000);

  it('a quiet day (empty current-issue list) is still a read', async () => {
    answer = movedToIn('[]');
    expect(await fetchCurrentIssueList()).toEqual([]);
  }, 15_000);
});

describe('an answer of the wrong shape is a failed read', () => {
  it.each([
    ['an HTML page', '<!doctype html><title>Access Denied</title>'],
    ['an empty body', ''],
    ['an error object instead of a list', '{"message":"Resource not found"}'],
  ])('%s', async (_name, body) => {
    answer = movedToIn(body);
    await expect(fetchCurrentIssueList()).rejects.toThrow();
  }, 15_000);

  it('a list where one IPO detail object belongs', async () => {
    answer = movedToIn('[]');
    await expect(fetchNSEIPODetailPayload('MONEYVIEW', 'EQ')).rejects.toThrow(/unexpected shape/);
  }, 15_000);
});

// NSE's list endpoint answered a bare {} for a category with no rows (ofs, 2026-09-07).
it('a bare {} on a list is zero rows, not a failed read', async () => {
  answer = movedToIn('{}');
  expect(await fetchCurrentIssueList()).toEqual([]);
  expect((await fetchAllIPOs('ofs')).ipos).toEqual([]);
}, 15_000);

describe('every other NSE file read checks each redirect hop itself', () => {
  beforeEach(() => {
    answer = () => redirect('https://files.example.org/x.csv');
  });
  // redirect 'manual' is the point: with the default, native fetch follows before any check.
  const guarded = () => {
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.redirect !== 'manual' || c.url.hostname === 'files.example.org')).toEqual([]);
  };

  it('daily price file', async () => {
    await fetchDailyFile('NSE', '2026-12-24').catch(() => undefined);
    guarded();
  });
  it('share action file', async () => {
    await fetchNseActions('2026-12-24').catch(() => undefined);
    guarded();
  });
  it('equity master lists', async () => {
    await fetchNseTrustMasterRows().catch(() => []);
    guarded();
  });
});

describe('a list whose rows cannot be read is not an empty list', () => {
  it.each([['upcoming list', fetchAllIPOs], ['current-issue list', fetchCurrentIPOs]])('%s fails', async (_name, read) => {
    answer = () => json('[null, null]');
    await expect(read()).rejects.toThrow(/2 rows, none of which could be read/);
  });

  it('a valid empty list still reads as empty', async () => {
    answer = () => json('[]');
    await expect(fetchCurrentIPOs()).resolves.toMatchObject({ ipos: [] });
  });
});
