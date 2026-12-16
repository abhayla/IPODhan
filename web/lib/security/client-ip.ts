/**
 * The client IP behind our proxies. A caller writes the first X-Forwarded-For entry, so it is never used.
 *
 * Trusted: CF-Connecting-IP (set by Cloudflare) and X-Real-IP (set by nginx from the socket address).
 * Last hop: the LAST X-Forwarded-For entry is the address nginx appended itself, which a caller cannot
 * write. It is a fallback so a missing trusted header never makes every caller share one counter.
 * This file is the only place that may read x-forwarded-for (checked by a unit test).
 */
export interface IpHeaders {
  get(name: string): string | null;
}

export const UNKNOWN_IP = 'unknown';

export function trustedClientIp(headers: IpHeaders): string {
  const cf = headers.get('cf-connecting-ip')?.trim();
  if (cf) return cf;
  const real = headers.get('x-real-ip')?.trim();
  if (real) return real;
  return UNKNOWN_IP;
}

export function clientIpOrLastHop(headers: IpHeaders): string {
  const trusted = trustedClientIp(headers);
  if (trusted !== UNKNOWN_IP) return trusted;
  const chain = headers.get('x-forwarded-for');
  const last = chain ? chain.split(',').pop()?.trim() : '';
  return last || UNKNOWN_IP;
}

/** For audit rows: the address, or null when none can be told. */
export function clientIpOrNull(headers: IpHeaders): string | null {
  const ip = clientIpOrLastHop(headers);
  return ip === UNKNOWN_IP ? null : ip;
}
