/** W2A-01 (requirement 2A.2): a BSE answer counts only from BSE's own address and in the expected form. */
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../../src/utils/scraper-utils.js', async (original) => ({
  ...(await original<typeof import('../../../src/utils/scraper-utils.js')>()),
  retryWithExponentialBackoff: (fn: () => Promise<unknown>) => fn(),
}));

import {
  scrapeBSEViaAPI,
  fetchBSEBoard,
  fetchBSEDetail,
  fetchBSEJson,
  fetchBSESubscription,
} from '../../../src/scrapers/bse-api-scraper.js';
import {
  scrapeBSEIPODetail,
  scrapeBSEIPODetails,
  scrapeBSEIPODetailWithDocuments,
} from '../../../src/scrapers/bse-detail-scraper.js';
import { isAllowedBseUrl, bseFetch, nseFetch } from '../../../src/scrapers/nse-host-guard.js';

const HOME_PAGE = '<!DOCTYPE html><html><head><title>BSE (formerly Bombay Stock Exchange)</title></head><body><a href="/">Home</a></body></html>';
const answer = (body: unknown, status = 200) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const redirectTo = (location: string) => new Response(null, { status: 302, headers: { location } });

function serve(route: (url: string) => Response) {
  const seen: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    seen.push(String(url));
    return route(String(url));
  });
  return seen;
}

afterEach(() => vi.unstubAllGlobals());

describe('BSE addresses', () => {
  it.each(['https://api.bseindia.com/x', 'https://www.bseindia.com/x', 'https://bseindia.com/x', 'https://listing.bseindia.com/x'])(
    'accepts %s',
    (url) => expect(isAllowedBseUrl(url)).toBe(true)
  );

  it.each([
    'http://api.bseindia.com/x',
    'https://bseindia.com.example.net/x',
    'https://notbseindia.com/x',
    'https://www.nseindia.com/x',
    'https://example.net/?u=https://api.bseindia.com/',
    'not a url',
  ])('refuses %s', (url) => expect(isAllowedBseUrl(url)).toBe(false));

  it('refuses a redirect to another host before requesting it', async () => {
    const seen = serve(() => redirectTo('https://example.net/block.html'));
    await expect(fetchBSEJson('IPO_HomePageDetail/w')).rejects.toThrow(/BSE read refused/);
    expect(seen).toEqual(['https://api.bseindia.com/BseIndiaAPI/api/IPO_HomePageDetail/w']);
  });

  it('follows a redirect that stays on BSE', async () => {
    const seen = serve((url) => (url.includes('/moved') ? answer({ Table: [] }) : redirectTo('https://www.bseindia.com/moved')));
    await expect(bseFetch('https://api.bseindia.com/a')).resolves.toBeInstanceOf(Response);
    expect(seen).toHaveLength(2);
  });

  it('keeps the NSE guard to NSE only', async () => {
    const seen = serve(() => redirectTo('https://www.bseindia.com/'));
    await expect(nseFetch('https://www.nseindia.com/api/x')).rejects.toThrow(/NSE read refused/);
    expect(seen).toHaveLength(1);
  });
});

const WRONG_FORMS: Array<[string, () => Response]> = [
  ['the home page', () => answer(HOME_PAGE)],
  ['an empty body', () => answer('')],
  ['an object without a list', () => answer({ Message: 'An error has occurred.' })],
  ['null', () => answer('null')],
  ['a redirect to BSE own error page', () => redirectTo('https://api.bseindia.com/error_Bse.html')],
  ['HTTP 403', () => answer('denied', 403)],
  ['a redirect elsewhere', () => redirectTo('https://example.net/')],
];

describe('the BSE list read', () => {
  it.each(WRONG_FORMS)('is a failed read, not zero IPOs, for %s', async (_name, wrong) => {
    serve((url) => (url.includes('error_Bse') ? answer(HOME_PAGE) : wrong()));
    await expect(scrapeBSEViaAPI()).rejects.toThrow(/BSE/);
    await expect(fetchBSEBoard()).rejects.toThrow(/BSE/);
  });

  it.each([[[]], [{ Table: [] }]])('still reads a genuine empty list %j as empty', async (body) => {
    serve(() => answer(body));
    await expect(scrapeBSEViaAPI()).resolves.toEqual({ ipos: [], subscriptions: [], errors: [] });
    await expect(fetchBSEBoard()).resolves.toEqual([]);
  });
});

describe('the BSE per-IPO reads', () => {
  const board = [
    { Scrip_name: 'Main Limited', IR_flag: 'IPO', IPO_NO: 1 },
    { Scrip_name: 'Small SME Limited', IR_flag: 'FPO', IR_FLAG_FULL: 'Fixed Price', IPO_NO: 2 },
  ];

  it('records a failed detail read for a mainboard and an SME row', async () => {
    serve((url) => answer(url.includes('HomePage') ? { Table: board } : HOME_PAGE));
    const result = await scrapeBSEViaAPI();
    expect(result.ipos).toEqual([]);
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]).toMatch(/^detail 1: BSE/);
    expect(result.errors[1]).toMatch(/^detail 2: BSE/);
  });

  it('fails a detail answer without a list instead of saying BSE has nothing', async () => {
    serve(() => answer({ status: 'error' }));
    await expect(fetchBSEDetail(1)).rejects.toThrow(/no list/);
  });

  // Recorded from api.bseindia.com on 30 Dec 2026 for an IPO number BSE does not have.
  it('still reads BSE own empty detail answer as nothing', async () => {
    serve(() => answer({ IPONO_0: [], IPONO_1: [], IPONO_2: [], IPONO_3: [], IPONO_4: [], status: 'success' }));
    await expect(fetchBSEDetail(99999999)).resolves.toBeNull();
  });

  it('fails a subscription answer without a list', async () => {
    serve(() => answer(HOME_PAGE));
    await expect(fetchBSESubscription(1, 'Main Limited')).rejects.toThrow(/BSE/);
  });
});

describe('the BSE detail page read', () => {
  const page = (symbol: string) =>
    `<table><tr><td class="TTRow_left">Symbol</td><td class="TTRow_left">${symbol}</td></tr></table>`;
  const url = (n: number) => `https://www.bseindia.com/markets/publicIssues/DisplayIPO.aspx?id=${n}`;

  it.each([
    ['the home page', () => answer(HOME_PAGE), /not an IPO detail page/],
    ['a redirect elsewhere', () => redirectTo('https://example.net/'), /BSE read refused/],
  ])('fails for %s', async (_name, wrong, message) => {
    serve(wrong);
    await expect(scrapeBSEIPODetail(url(1))).rejects.toThrow(message);
    await expect(scrapeBSEIPODetailWithDocuments(url(1), 'ipo-1')).rejects.toThrow(message);
  });

  it('never requests an address that is not BSE', async () => {
    const seen = serve(() => answer(page('X')));
    await expect(scrapeBSEIPODetail('https://example.net/DisplayIPO.aspx')).rejects.toThrow(/BSE read refused/);
    expect(seen).toEqual([]);
  });

  it('keeps each detail at its own address when one page fails', async () => {
    serve((u) => answer(u.endsWith('id=1') ? HOME_PAGE : page('SECOND')));
    const result = await scrapeBSEIPODetails([url(1), url(2)], 0);
    expect(result.details[0]).toBeUndefined();
    expect(result.details[1]?.symbol).toBe('SECOND');
    expect(result.errors).toHaveLength(1);
  });
});
