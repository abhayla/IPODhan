/**
 * The only hosts an NSE read (row E-nse-host-redirect) or a BSE read (row W2A-01) may talk to.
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

async function followOnOwnHosts(
  exchange: 'NSE' | 'BSE',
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
