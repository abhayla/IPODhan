/**
 * The only hosts an NSE read (row E-nse-host-redirect), a BSE read (row W2A-01) or a Chittorgarh read
 * (row W2A-13) may talk to, and the form a Chittorgarh answer must have to count.
 *
 * www.nseindia.com answers 301 to www.nseindia.in since late 2026. nseindia.in
 * is accepted because NSE's own server sends us there; no official notice of the
 * move has been found. Any other host is refused BEFORE it is requested.
 */

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

export class NseHostRefusedError extends Error {
  constructor(url: string) {
    super(`NSE read refused: ${url} is not an accepted NSE address (https on nseindia.com, its subdomains, nseindia.in or www.nseindia.in)`);
    this.name = 'NseHostRefusedError';
  }
}

export function isAllowedNseUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return host === 'nseindia.com' || host.endsWith('.nseindia.com') || host === 'nseindia.in' || host === 'www.nseindia.in';
}

export class BseHostRefusedError extends Error {
  constructor(url: string) {
    super(`BSE read refused: ${url} is not an accepted BSE address (https on bseindia.com or its subdomains)`);
    this.name = 'BseHostRefusedError';
  }
}

export function isAllowedBseUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return host === 'bseindia.com' || host.endsWith('.bseindia.com');
}

export class ChittorgarhHostRefusedError extends Error {
  constructor(url: string) {
    super(`Chittorgarh read refused: ${url} is not an accepted Chittorgarh address (https on chittorgarh.com or its subdomains)`);
    this.name = 'ChittorgarhHostRefusedError';
  }
}

export function isAllowedChittorgarhUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return host === 'chittorgarh.com' || host.endsWith('.chittorgarh.com');
}

export function assertChittorgarhUrl(url: string): void {
  if (!isAllowedChittorgarhUrl(url)) throw new ChittorgarhHostRefusedError(url);
}

export function assertBseUrl(url: string): void {
  if (!isAllowedBseUrl(url)) throw new BseHostRefusedError(url);
}

export function assertNseUrl(url: string): void {
  if (!isAllowedNseUrl(url)) throw new NseHostRefusedError(url);
}

/** For readers that serve both exchanges: NSE addresses go through the guard, others are untouched. */
export function guardedFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const target = String(url);
  return isAllowedNseUrl(target) ? nseFetch(target, init) : fetch(url, init);
}

/**
 * `fetch` for NSE: follows redirects itself so each hop's host is checked first.
 * A cross-origin hop drops Cookie and Authorization, as native `fetch` does, so
 * a read that works today sends exactly what it sent before.
 */
export async function nseFetch(url: string, init: RequestInit = {}): Promise<Response> {
  return followOnOwnHosts('NSE', assertNseUrl, url, init);
}

/** `fetch` for BSE, with the same per-hop host check as `nseFetch`. */
export async function bseFetch(url: string, init: RequestInit = {}): Promise<Response> {
  return followOnOwnHosts('BSE', assertBseUrl, url, init);
}

/** `fetch` for Chittorgarh, with the same per-hop host check as `nseFetch`. */
export async function chittorgarhFetch(url: string, init: RequestInit = {}): Promise<Response> {
  return followOnOwnHosts('Chittorgarh', assertChittorgarhUrl, url, init);
}

/**
 * One report answer. Chittorgarh answers 200 with `{msg:'-1', error}` when it has nothing to say, so only an
 * answer that carries the table counts; an empty table is a genuine "no rows".
 */
export async function readChittorgarhReport<T extends { reportTableData: unknown[] }>(
  response: Response,
  report: string
): Promise<T> {
  let json: unknown;
  try {
    json = await response.json();
  } catch (error) {
    throw new Error(`Chittorgarh ${report} answered with no JSON`, { cause: error });
  }
  const body = (json ?? {}) as { reportTableData?: unknown; error?: unknown };
  if (!Array.isArray(body.reportTableData)) {
    const said = body.error ? `: ${String(body.error)}` : '';
    throw new Error(`Chittorgarh ${report} answered with no table${said}`);
  }
  return json as T;
}

/**
 * Part of a report read failed. It is raised, so the read is never taken for complete; the rows that did arrive
 * are carried for a caller that may use them one by one.
 */
export class ChittorgarhPartialReadError<T> extends Error {
  constructor(
    message: string,
    readonly rows: T[],
    cause: unknown
  ) {
    super(message, { cause });
    this.name = 'ChittorgarhPartialReadError';
  }
}

/** A dead IPO id: Chittorgarh sends it to a report list page. As good as a 404, the site itself is answering. */
export class ChittorgarhIpoPageGone extends Error {}

/**
 * An IPO detail page names itself in its canonical link. A home, list or block page answers 200 too (a dead
 * IPO id is redirected to a report list), and reading it would report every field as not printed.
 */
export function assertChittorgarhIpoPage(html: string, url: string): void {
  const tag = /<link\b[^>]*\brel="canonical"[^>]*>/i.exec(html)?.[0] ?? '';
  const canonical = /\bhref="([^"]*)"/i.exec(tag)?.[1] ?? '';
  const named = isAllowedChittorgarhUrl(canonical) ? ipoPageId(canonical) : null;
  const asked = ipoPageId(url);
  if (named !== null && (asked === null || asked === named)) return;
  const message = `Chittorgarh answered ${url} with a page that is not that IPO's detail page`;
  const listPage = isAllowedChittorgarhUrl(canonical) && new URL(canonical).pathname.startsWith('/report/');
  throw listPage ? new ChittorgarhIpoPageGone(message) : new Error(message);
}

function ipoPageId(url: string): string | null {
  return /\/ipo\/[^/]+\/(\d+)\/?(?:[?#]|$)/.exec(url)?.[1] ?? null;
}

async function followOnOwnHosts(
  exchange: 'NSE' | 'BSE' | 'Chittorgarh',
  assertOwnUrl: (url: string) => void,
  url: string,
  init: RequestInit
): Promise<Response> {
  let current = url;
  let request: RequestInit = init;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertOwnUrl(current);
    const response = await fetch(current, { ...request, redirect: 'manual' });
    if (!REDIRECT_STATUSES.has(response.status)) return response;
    const location = response.headers.get('location');
    if (!location) return response;
    await response.body?.cancel().catch(() => {});
    const next = new URL(location, current);
    if (next.origin !== new URL(current).origin) {
      const headers = new Headers(request.headers);
      headers.delete('cookie');
      headers.delete('authorization');
      request = { ...request, headers };
    }
    current = next.toString();
  }
  throw new Error(`${exchange} read refused: more than ${MAX_REDIRECTS} redirects from ${url}`);
}
