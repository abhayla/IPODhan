/**
 * Item 7 S5 (OD-29, F-150, F-155): the post-listing price reads, on the REAL client
 * functions, fed the REAL responses captured by the core-proof run on 2026-09-24
 * (scraper/tests/fixtures/post-listing-price/live-quotes-2026-09-24.json). Every test
 * counts the HTTP calls it caused (T-568: the call budget §7.4 counts calls).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  readNsePrice,
  readBsePrice,
  parseNseIstTimestamp,
  parseBseAsOn,
  nseSeriesOrder,
  isAsOfTooFarInFuture,
  parseNseSymbolData,
} from '../../../src/scrapers/post-listing-quote';
import { resetNseSessionForTests } from '../../../src/scrapers/nse-api-client';
import { parseBseScripPayload, indexBseScrips } from '../../../src/scrapers/bse-scrip-master';

const ROOT = join(__dirname, '..', '..', '..', '..');
const LIVE = JSON.parse(readFileSync(join(__dirname, '..', '..', 'fixtures', 'post-listing-price', 'live-quotes-2026-09-24.json'), 'utf8')).responses as Record<string, string>;
const FAIL = JSON.parse(readFileSync(join(__dirname, '..', '..', 'fixtures', 'post-listing-price', 'endpoint-failure-shapes-2026-09-24.json'), 'utf8')).responses as Record<string, string>;
const BSE_LIST = readFileSync(join(ROOT, 'docs', 'design', 'probes', 'fixtures', 'bse', 'ListofScripData.sample.json'), 'utf8');

type Route = (url: string) => { status: number; body: string; setCookie?: string } | null;

function serve(route: Route) {
  const urls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (u: string | URL) => {
    const url = String(u);
    urls.push(url);
    if (url === 'https://www.nseindia.com' || url.includes('/market-data/all-upcoming-issues-ipo')) {
      return new Response('<html></html>', { status: 200, headers: { 'set-cookie': `nsit=${urls.length}; Path=/` } });
    }
    const hit = route(url);
    if (!hit) throw new Error(`unrouted ${url}`);
    return new Response(hit.body, { status: hit.status });
  }));
  return urls;
}

const nseQuote = (url: string) => {
  const u = new URL(url);
  if (!u.pathname.endsWith('/GetQuoteApi')) return null;
  const key = `nse-${u.searchParams.get('symbol')}-${u.searchParams.get('series')}`;
  const found = Object.keys(LIVE).find((k) => k.startsWith(`${key}-`));
  if (!found) return { status: 404, body: '{"error":"Unexpected end of JSON input"}' };
  return { status: Number(found.split('-').pop()), body: LIVE[found] };
};

const quoteCalls = (urls: string[]) => urls.filter((u) => u.includes('GetQuoteApi'));
const warmUps = (urls: string[]) => urls.filter((u) => !u.includes('/api/') && u.includes('nseindia.com'));

describe('NSE getSymbolData (F-150), real responses', () => {
  beforeEach(() => resetNseSessionForTests());
  afterEach(() => vi.unstubAllGlobals());

  it('mainboard EQ found: 2 warm-up page loads + 1 quote call, price and as-of from the real body', async () => {
    const urls = serve(nseQuote);
    const q = await readNsePrice('HEROMOTORS', 'MAINBOARD');
    expect(q.kind).toBe('price');
    if (q.kind !== 'price') return;
    expect(q.price).toBe(117.31);
    expect(q.series).toBe('EQ');
    expect(q.isin).toBe('INE012G01022');
    expect(q.asOfText).toBe('24-Sep-2026 12:17:31');
    expect(q.asOf.toISOString()).toBe('2026-09-24T06:47:31.000Z');
    expect(q.calls).toBe(1);
    expect(warmUps(urls)).toHaveLength(2);
    expect(quoteCalls(urls)).toHaveLength(1);
    expect(urls).toHaveLength(3);
  }, 10_000);

  it('SME: wrong series SM answers 404, the next series ST answers — 2 quote calls, not a no-symbol read', async () => {
    const urls = serve(nseQuote);
    const q = await readNsePrice('VINOD', 'SME');
    expect(q.kind).toBe('price');
    if (q.kind !== 'price') return;
    expect(q.series).toBe('ST');
    expect(q.price).toBe(69.25);
    expect(q.calls).toBe(2);
    expect(quoteCalls(urls).map((u) => new URL(u).searchParams.get('series'))).toEqual(['SM', 'ST']);
  }, 10_000);

  it('no such symbol: every series answers 404 — exactly 4 quote calls and a no-symbol outcome', async () => {
    const urls = serve(nseQuote);
    const q = await readNsePrice('ZZNOSUCHSYM', 'MAINBOARD');
    expect(q.kind).toBe('no-symbol');
    expect(q.calls).toBe(4);
    expect(quoteCalls(urls).map((u) => new URL(u).searchParams.get('series'))).toEqual(['EQ', 'BE', 'SM', 'ST']);
  }, 10_000);

  it('a 403 refreshes the session ONCE, retries ONCE, then is refused (never a no-symbol read)', async () => {
    const urls = serve((u) => (u.includes('GetQuoteApi') ? { status: 403, body: LIVE['bse-bare-ua'] } : null));
    const q = await readNsePrice('HEROMOTORS', 'MAINBOARD');
    expect(q.kind).toBe('refused');
    expect(quoteCalls(urls)).toHaveLength(2);
    expect(warmUps(urls)).toHaveLength(4);
  }, 15_000);

  it('series order: mainboard EQ first, SME SM then ST', () => {
    expect(nseSeriesOrder('MAINBOARD')).toEqual(['EQ', 'BE', 'SM', 'ST']);
    expect(nseSeriesOrder('SME')).toEqual(['SM', 'ST', 'EQ', 'BE']);
    expect(nseSeriesOrder('SME', 'ST')).toEqual(['ST', 'SM', 'EQ', 'BE']);
  });
});

describe('BSE (F-150, F-155), real responses', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('getScripHeaderData by scrip code: 1 call, LTP and the IST Ason converted to UTC', async () => {
    const urls = serve((u) => (u.includes('scripcode=544936') ? { status: 200, body: LIVE['bse-544936-200'] } : null));
    const q = await readBsePrice('544936');
    expect(q.kind).toBe('price');
    if (q.kind !== 'price') return;
    expect(q.price).toBe(117.43); // Header.LTP (the core-proof printout read the same body: 117.43)
    expect(q.asOfText).toMatch(/^24 Sep 26 \| 12:1\d$/);
    expect(q.asOf.toISOString().slice(0, 13)).toBe('2026-09-24T06');
    expect(urls).toHaveLength(1);
  });

  it('an SME (group M) scrip answers the same endpoint (segment=Equity covers SME, measured 2026-09-24)', async () => {
    serve(() => ({ status: 200, body: LIVE['bse-534708-200'] }));
    const q = await readBsePrice('534708');
    expect(q.kind).toBe('price');
  });

  it('an unknown scrip code is a no-symbol answer', async () => {
    serve(() => ({ status: 200, body: LIVE['bse-999999-200'] }));
    const q = await readBsePrice('999999');
    expect(q.kind).toBe('no-symbol');
  });

  it('the page BSE serves a bare User-Agent is a named refusal, never a price and never a no-symbol read', async () => {
    serve(() => ({ status: 200, body: LIVE['bse-bare-ua'] }));
    const q = await readBsePrice('544936');
    expect(q.kind).toBe('refused');
    if (q.kind === 'refused') expect(q.detail).toMatch(/non-JSON body/);
  });

  it('ListofScripData maps ISIN -> SCRIP_CD (real rows, including an SME group-M scrip)', () => {
    const master = indexBseScrips(parseBseScripPayload(BSE_LIST));
    expect(master.byIsin.get('INE565E01016')?.scripCode).toBe('519604');
    const sme = master.byIsin.get('INE0JSJ01014');
    expect(sme?.scripCode).toBe('543464');
    expect(sme?.group).toBe('M');
  });
});

describe('exchange timestamps are IST wall clock', () => {
  it('NSE lastUpdateTime converts with +05:30, not as UTC or local time', () => {
    expect(parseNseIstTimestamp('24-Sep-2026 12:13:42')?.toISOString()).toBe('2026-09-24T06:43:42.000Z');
    expect(parseNseIstTimestamp('23-Sep-2026 16:00:00')?.toISOString()).toBe('2026-09-23T10:30:00.000Z');
    expect(parseNseIstTimestamp('garbage')).toBeNull();
  });
  it('BSE Ason converts with +05:30', () => {
    expect(parseBseAsOn('24 Sep 26 | 12:13')?.toISOString()).toBe('2026-09-24T06:43:00.000Z');
    expect(parseBseAsOn('')).toBeNull();
  });
});

/**
 * Round 5 (Tier A MAJOR 1): `new Date(...)` silently rolls 31-Feb forward into 3-Mar instead
 * of rejecting it. A date string that does not round-trip back to the same day/month/year is
 * refused, never read as a real as-of time.
 */
describe('exchange timestamps that do not round-trip are refused (round 5, Tier A MAJOR 1)', () => {
  it('NSE: 31-Feb rolls forward in Date() but is refused here, not silently read as 3-Mar', () => {
    expect(parseNseIstTimestamp('31-Feb-2026 10:00:00')).toBeNull();
  });
  it('NSE: a real leap-day date round-trips fine', () => {
    // 2028 is a leap year; Feb 29 exists.
    expect(parseNseIstTimestamp('29-Feb-2028 10:00:00')?.toISOString()).toBe('2028-02-29T04:30:00.000Z');
  });
  it('NSE: 31-Feb in a non-leap year is still refused', () => {
    expect(parseNseIstTimestamp('29-Feb-2026 10:00:00')).toBeNull();
  });
  it('BSE: 31-Feb is refused, never rolled to 3-Mar', () => {
    expect(parseBseAsOn('31 Feb 26 | 10:00')).toBeNull();
  });
});

/**
 * Round 5 (Tier A MINOR 6): a zero or negative price is refused by the PARSER itself, not
 * only by the writer's throw (`writePostListingPrice`) three layers downstream.
 */
describe('a zero or negative NSE price is refused by the parser (round 5, Tier A MINOR 6)', () => {
  const body = (lastPrice: number) => JSON.stringify({
    equityResponse: [{
      tradeInfo: { lastPrice },
      lastUpdateTime: '24-Sep-2026 12:13:42',
      metaData: { isinCode: 'INE012G01022', series: 'EQ' },
      secInfo: { isSuspended: 'Active' },
    }],
  });
  it('price 0 parses to null, not a quote', () => {
    expect(parseNseSymbolData(body(0))).toBeNull();
  });
  it('a negative price parses to null, not a quote', () => {
    expect(parseNseSymbolData(body(-5))).toBeNull();
  });
  it('a positive price parses fine', () => {
    expect(parseNseSymbolData(body(117.31))?.price).toBe(117.31);
  });
});

describe('as-of far in the future is refused (round 5, Tier A MAJOR 1)', () => {
  it('more than 5 minutes ahead of now is too far in the future', () => {
    const now = new Date('2026-09-24T06:45:00Z');
    expect(isAsOfTooFarInFuture(new Date('2026-09-24T06:55:00Z'), now)).toBe(true);
  });
  it('exactly 5 minutes ahead is NOT too far (boundary)', () => {
    const now = new Date('2026-09-24T06:45:00Z');
    expect(isAsOfTooFarInFuture(new Date('2026-09-24T06:50:00Z'), now)).toBe(false);
  });
  it('in the past is never too far in the future', () => {
    const now = new Date('2026-09-24T06:45:00Z');
    expect(isAsOfTooFarInFuture(new Date('2026-09-24T00:00:00Z'), now)).toBe(false);
  });
});

/**
 * Round 5 (Tier A MINOR 3): the real captured fixture (secInfo.isSuspended) is the only
 * NSE trading-status field this response carries. A value other than "Active" means no
 * price this run, the same as BSE's own suspension case (round 3).
 */
describe('NSE suspension (round 5, Tier A MINOR 3, real fixture field secInfo.isSuspended)', () => {
  it('the real HEROMOTORS/CSM/VINOD fixtures all carry isSuspended "Active" and are priced', async () => {
    const urls = serve(nseQuote);
    const q = await readNsePrice('HEROMOTORS', 'MAINBOARD');
    expect(q.kind).toBe('price');
    expect(urls.length).toBeGreaterThan(0);
  });

  it('a suspended row (isSuspended not "Active") is refused, never priced off a stale LTP', async () => {
    const suspendedBody = JSON.stringify({
      equityResponse: [
        {
          tradeInfo: { lastPrice: 0.89 },
          lastUpdateTime: '22-Jun-2023 15:59:00',
          metaData: { isinCode: 'INE0ABC01234', series: 'EQ' },
          secInfo: { isSuspended: 'Suspended' },
        },
      ],
    });
    const urls = serve((url) => {
      if (!url.includes('/GetQuoteApi')) return null;
      return { status: 200, body: suspendedBody };
    });
    const q = await readNsePrice('SUSP', 'MAINBOARD');
    expect(q.kind).toBe('refused');
    if (q.kind !== 'refused') return;
    expect(q.detail).toMatch(/scrip suspended: isSuspended=Suspended/);
    expect(urls.length).toBeGreaterThan(0);
  });
});

/**
 * Round 2 (Tier A MAJOR 1): an exchange OUTAGE is never read as "no such symbol".
 * Only an HTTP 404 or a well-formed JSON body that explicitly carries no quote
 * (`equityResponse: []`) is a no-such-symbol answer for a series; an HTML 200, an
 * empty `{}`, an empty body, a 403, a 5xx or a timeout is REFUSED (unknown), with its
 * cause, and stops the read.
 */
describe('NSE outage shapes are refused, never no-symbol (round 2)', () => {
  const always = (res: { status: number; body: string } | Error) => {
    const seen: string[] = [];
    const fetchRaw = async (_symbol: string, series: string) => {
      seen.push(series);
      if (res instanceof Error) throw res;
      return res;
    };
    return { seen, fetchRaw };
  };
  const cases: Array<[string, { status: number; body: string } | Error, RegExp]> = [
    ['an HTML 200 page', { status: 200, body: LIVE['bse-bare-ua'] }, /non-JSON/],
    ['an empty JSON object {}', { status: 200, body: '{}' }, /no equityResponse/],
    ['an empty body', { status: 200, body: '' }, /empty body/],
    ['a 403 Access Denied', { status: 403, body: 'Access Denied' }, /HTTP 403/],
    ['a 503', { status: 503, body: 'Service Unavailable' }, /HTTP 503/],
    ['a timeout', Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }), /network: .*timeout/],
  ];
  for (const [label, res, cause] of cases) {
    it(`${label}: refused on the first series, with its cause, 1 call`, async () => {
      const h = always(res);
      const q = await readNsePrice('HEROMOTORS', 'MAINBOARD', { fetchRaw: h.fetchRaw });
      expect(q.kind).toBe('refused');
      if (q.kind !== 'refused') return;
      expect(q.detail).toMatch(cause);
      expect(q.calls).toBe(1);
      expect(h.seen).toEqual(['EQ']);
    });
  }

  it('a 404 on EQ then an outage on BE: refused (unknown), never no-symbol', async () => {
    const fetchRaw = async (_s: string, series: string) =>
      series === 'EQ' ? { status: 404, body: '{"error":"Unexpected end of JSON input"}' } : { status: 200, body: '{}' };
    const q = await readNsePrice('X', 'MAINBOARD', { fetchRaw });
    expect(q.kind).toBe('refused');
    expect(q.calls).toBe(2);
  });

  it('an explicit empty quote list (equityResponse: []) on every series is a no-symbol answer', async () => {
    const fetchRaw = async () => ({ status: 200, body: '{"equityResponse":[]}' });
    const q = await readNsePrice('X', 'MAINBOARD', { fetchRaw });
    expect(q.kind).toBe('no-symbol');
    expect(q.calls).toBe(4);
  });

  it('the cached series is asked first: an SME cached as ST costs 1 call, not 2', async () => {
    const seen: string[] = [];
    const fetchRaw = async (_s: string, series: string) => {
      seen.push(series);
      return series === 'ST' ? { status: 200, body: LIVE['nse-VINOD-ST-200'] } : { status: 404, body: LIVE['nse-VINOD-SM-404'] };
    };
    const first = await readNsePrice('VINOD', 'SME', { fetchRaw });
    expect(first.calls).toBe(2);
    const second = await readNsePrice('VINOD', 'SME', { fetchRaw, cachedSeries: first.kind === 'price' ? first.series : null });
    expect(second.kind).toBe('price');
    expect(second.calls).toBe(1);
    expect(seen).toEqual(['SM', 'ST', 'ST']);
  });
});

describe('BSE outage shapes are refused (round 2)', () => {
  it('an HTML 200, a 5xx and a timeout are refused; only a JSON body with no scrip is no-symbol', async () => {
    const html = await readBsePrice('544936', { fetchRaw: async () => ({ status: 200, body: LIVE['bse-bare-ua'] }) });
    expect(html.kind).toBe('refused');
    const five = await readBsePrice('544936', { fetchRaw: async () => ({ status: 502, body: 'Bad Gateway' }) });
    expect(five.kind).toBe('refused');
    const slow = await readBsePrice('544936', { fetchRaw: async () => { throw new Error('The operation was aborted due to timeout'); } });
    expect(slow.kind).toBe('refused');
    const empty = await readBsePrice('544936', { fetchRaw: async () => ({ status: 200, body: '{}' }) });
    expect(empty.kind).toBe('refused');
    const none = await readBsePrice('999999', { fetchRaw: async () => ({ status: 200, body: LIVE['bse-999999-200'] }) });
    expect(none.kind).toBe('no-symbol');
  });
});

/**
 * Round 3 (built on the round-2 independent review, MAJOR): a 404 is "no such symbol" ONLY
 * when its body is NSE's measured JSON error shape. A renamed or retired GetQuoteApi route
 * also answers 404, as an HTML page (captured live 2026-09-24): that is an endpoint failure,
 * UNKNOWN, never counted toward delisting.
 */
describe('NSE 404 shapes (round 3)', () => {
  it('the real no-such-series 404 body is JSON {"error": ...}', () => {
    expect(JSON.parse(LIVE['nse-ZZNOSUCHSYM-EQ-404'])).toEqual({ error: 'Unexpected end of JSON input' });
    expect(FAIL['nse-GetQuoteApiRetired-EQ-404'].startsWith('<!DOCTYPE html>')).toBe(true);
  });

  const cases: Array<[string, string]> = [
    ['an HTML 404 page (a renamed/retired route, real capture)', FAIL['nse-GetQuoteApiRetired-EQ-404']],
    ['a 404 with an empty body', ''],
    ['a 404 with a JSON body that is not the error shape', '{"message":"Not Found"}'],
    ['a 404 with a JSON error that is not a string', '{"error":{}}'],
  ];
  for (const [label, body] of cases) {
    it(`${label}: refused (unknown) on the first series, 1 call, with its cause`, async () => {
      const seen: string[] = [];
      const q = await readNsePrice('CSM', 'MAINBOARD', { fetchRaw: async (_s, series) => { seen.push(series); return { status: 404, body }; } });
      expect(q.kind).toBe('refused');
      if (q.kind === 'refused') expect(q.detail).toMatch(/HTTP 404/);
      expect(seen).toEqual(['EQ']);
    });
  }

  it('the real JSON 404 on every series is still a no-symbol answer (4 calls)', async () => {
    const q = await readNsePrice('ZZNOSUCHSYM', 'MAINBOARD', { fetchRaw: async (_s, series) => ({ status: 404, body: LIVE[`nse-ZZNOSUCHSYM-${series}-404`] }) });
    expect(q.kind).toBe('no-symbol');
    expect(q.calls).toBe(4);
  });
});

/**
 * Round 3 (review MINOR 1): only a BSE answer that says DELISTED is a no-such-symbol answer.
 * Measured 2026-09-24: a suspended scrip (500102, Ballarpur, in BSE's status=Suspended list)
 * answers Category "Listed", DisplayText "Suspended due to Procedural reasons" and a 2023 LTP.
 * Recognised categories: "Listed" (read the price, unless the display text says suspended) and
 * "Delisted" (no-symbol). Anything else (Suspended, Permitted, blank with a named scrip, a new
 * word) is UNKNOWN: it is not evidence the scrip does not exist.
 */
describe('BSE categories and suspension (round 3)', () => {
  const withCategory = (category: string) => {
    const j = JSON.parse(FAIL['bse-500102-suspended-200']);
    j.Header.Category = category;
    j.Cmpname.Category = category;
    j.Header.DisplayText = '';
    j.Header.IDB_DisplayText = '';
    return JSON.stringify(j);
  };

  it('a suspended scrip (real body: Category Listed, DisplayText Suspended) is refused, never a price and never no-symbol', async () => {
    const q = await readBsePrice('500102', { fetchRaw: async () => ({ status: 200, body: FAIL['bse-500102-suspended-200'] }) });
    expect(q.kind).toBe('refused');
    if (q.kind === 'refused') expect(q.detail).toMatch(/Suspended due to Procedural reasons/);
  });

  it('Category Suspended is refused (unknown), not no-symbol', async () => {
    const q = await readBsePrice('500102', { fetchRaw: async () => ({ status: 200, body: withCategory('Suspended') }) });
    expect(q.kind).toBe('refused');
    if (q.kind === 'refused') expect(q.detail).toMatch(/category Suspended/);
  });

  it('an unrecognised category is refused (unknown)', async () => {
    const q = await readBsePrice('500102', { fetchRaw: async () => ({ status: 200, body: withCategory('Permitted') }) });
    expect(q.kind).toBe('refused');
  });

  it('Category Delisted is a delisting report (#983: kept apart from no-such-symbol)', async () => {
    const q = await readBsePrice('500102', { fetchRaw: async () => ({ status: 200, body: withCategory('Delisted') }) });
    expect(q.kind).toBe('delisted');
  });

  it('Category Listed with no suspension text still reads the price', async () => {
    const q = await readBsePrice('500102', { fetchRaw: async () => ({ status: 200, body: withCategory('Listed') }) });
    expect(q.kind).toBe('price');
  });
});

describe('2A.4: readBsePrice marks a request BSE did not answer apart from an answer with no price', () => {
  const read = (fetchRaw: () => Promise<{ status: number; body: string }>) => readBsePrice('500001', { fetchRaw });

  it.each([
    ['HTTP 403', async () => ({ status: 403, body: 'Forbidden' })],
    ['an Access Denied page', async () => ({ status: 200, body: '<H1>Access Denied</H1>' })],
    ['a non-JSON body', async () => ({ status: 200, body: '<html></html>' })],
    ['an empty object', async () => ({ status: 200, body: '{}' })],
    ['a network error', async () => { throw new Error('timeout'); }],
  ])('%s is noAnswer', async (_label, fetchRaw) => {
    expect(await read(fetchRaw)).toMatchObject({ kind: 'refused', noAnswer: true });
  });

  it('a suspended scrip is refused but answered', async () => {
    const body = JSON.stringify({ Header: { LTP: '1', Ason: '22 Jun 23 | 12:00' }, Cmpname: { FullN: 'X', Category: 'Suspended' } });
    const q = await read(async () => ({ status: 200, body }));
    expect(q.kind).toBe('refused');
    expect((q as { noAnswer?: boolean }).noAnswer).toBeUndefined();
  });
});

/**
 * Row E-sme-current-price-none (req 1.12, 10.7): a share that moves between NSE's two series
 * (SME ST -> SM after its first ten sessions, mainboard EQ <-> BE) while the job still asks the
 * cached one first. NSE answers the old series with something other than "no such series", so
 * without a second read the price stops on the last day of the old series (7 NSE SME IPOs on
 * 31 Dec 2026). Bodies are the real VINOD ST answer with only price, time and status changed.
 */
describe('NSE series change (E-sme-current-price-none)', () => {
  const NOW = new Date('2026-12-31T06:00:00.000Z'); // 31 Dec, 11:30 IST
  const body = (series: string, at: string, price: number, suspended?: string) => {
    const parsed = JSON.parse(LIVE['nse-VINOD-ST-200']);
    const row = parsed.equityResponse[0];
    row.lastUpdateTime = at;
    row.tradeInfo.lastPrice = price;
    row.orderBook.lastPrice = price;
    row.metaData.series = series;
    if (suspended) row.secInfo.isSuspended = suspended;
    return { status: 200, body: JSON.stringify(parsed) };
  };
  const NO_SERIES = { status: 404, body: LIVE['nse-VINOD-SM-404'] };
  const serveSeries = (answers: Record<string, { status: number; body: string }>) => {
    const seen: string[] = [];
    const fetchRaw = async (_s: string, series: string) => {
      seen.push(series);
      return answers[series] ?? NO_SERIES;
    };
    return { seen, fetchRaw };
  };
  const read = (segment: string, cachedSeries: string, h: { fetchRaw: (s: string, series: string) => Promise<{ status: number; body: string }> }) =>
    readNsePrice('X', segment, { cachedSeries, fetchRaw: h.fetchRaw, now: NOW });

  const OLD_ST = body('ST', '28-Dec-2026 15:31:00', 48.7);
  const TODAY_SM = body('SM', '31-Dec-2026 11:29:00', 39.5);

  it('SME cached ST, ST answers an old price, SM traded today: the SM price wins', async () => {
    const h = serveSeries({ ST: OLD_ST, SM: TODAY_SM });
    const q = await read('SME', 'ST', h);
    expect(q).toMatchObject({ kind: 'price', series: 'SM', price: 39.5, calls: 2 });
    expect(h.seen).toEqual(['ST', 'SM']);
  });

  it('mainboard cached EQ, moved to BE: the BE price wins', async () => {
    const h = serveSeries({ EQ: body('EQ', '28-Dec-2026 15:31:00', 100), BE: body('BE', '31-Dec-2026 11:29:00', 95) });
    expect(await read('MAINBOARD', 'EQ', h)).toMatchObject({ kind: 'price', series: 'BE', price: 95 });
  });

  it('cached series traded today: 1 call, no second read', async () => {
    const h = serveSeries({ SM: TODAY_SM, ST: OLD_ST });
    expect(await read('SME', 'SM', h)).toMatchObject({ kind: 'price', series: 'SM', calls: 1 });
    expect(h.seen).toEqual(['SM']);
  });

  it('not traded today: its own newer price and date stay, the older series does not replace it', async () => {
    const h = serveSeries({ SM: body('SM', '30-Dec-2026 15:20:00', 43.85), ST: OLD_ST });
    const q = await read('SME', 'SM', h);
    expect(q).toMatchObject({ kind: 'price', series: 'SM', price: 43.85, asOfText: '30-Dec-2026 15:20:00', calls: 2 });
  });

  it('old price and the other series has no quote or an outage: the old price is returned as before', async () => {
    for (const other of [NO_SERIES, { status: 503, body: 'Service Unavailable' }]) {
      const h = serveSeries({ ST: OLD_ST, SM: other });
      expect(await read('SME', 'ST', h)).toMatchObject({ kind: 'price', series: 'ST', price: 48.7, calls: 2 });
    }
  });

  it('cached series answers an unusable or suspended row and the other traded today: the other wins', async () => {
    for (const dead of [body('ST', '28-Dec-2026 15:31:00', 0), body('ST', '28-Dec-2026 15:31:00', 48.7, 'Suspended')]) {
      const h = serveSeries({ ST: dead, SM: TODAY_SM });
      expect(await read('SME', 'ST', h)).toMatchObject({ kind: 'price', series: 'SM', price: 39.5 });
    }
  });

  it('old series reports a permanent suspension and the other traded today: a price, not a delisting report', async () => {
    const dead = JSON.parse(body('ST', '28-Dec-2026 15:31:00', 0).body);
    dead.equityResponse[0].secInfo.secStatus = 'Permanent Suspended';
    const h = serveSeries({ ST: { status: 200, body: JSON.stringify(dead) }, SM: TODAY_SM });
    expect(await read('SME', 'ST', h)).toMatchObject({ kind: 'price', series: 'SM' });
  });

  it('a suspended share whose other series only has an old price stays refused', async () => {
    const h = serveSeries({ SM: body('SM', '31-Dec-2026 11:00:00', 40, 'Suspended'), ST: OLD_ST });
    expect(await read('SME', 'SM', h)).toMatchObject({ kind: 'refused', calls: 2 });
  });

  it('an outage or empty answer on the cached series: refused, no second read', async () => {
    for (const bad of [{ status: 503, body: 'x' }, { status: 200, body: '' }, { status: 200, body: '{}' }]) {
      const h = serveSeries({ ST: bad, SM: TODAY_SM });
      expect(await read('SME', 'ST', h)).toMatchObject({ kind: 'refused', calls: 1 });
    }
  });
});
