/**
 * Browser-stored watchlist: a list of IPO slugs in localStorage, no login, nothing sent to the server.
 * Every function tolerates missing or corrupt storage (private mode, quota, hand-edited values).
 */
export const WATCHLIST_KEY = 'ipodhan:watchlist:v1';
export const WATCHLIST_MAX = 20;
export const WATCHLIST_EVENT = 'ipodhan:watchlist-changed';

const SLUG = /^[a-z0-9][a-z0-9-]{0,254}$/;

/** Parse a stored value into a clean, de-duplicated, capped slug list. */
export function parseWatchlist(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    const out: string[] = [];
    for (const s of v) {
      if (typeof s === 'string' && SLUG.test(s) && !out.includes(s)) out.push(s);
    }
    return out.slice(0, WATCHLIST_MAX);
  } catch {
    return [];
  }
}

export function toggleSlug(list: string[], slug: string): string[] {
  if (!SLUG.test(slug)) return list;
  if (list.includes(slug)) return list.filter((s) => s !== slug);
  // newest first; the oldest entry drops when the cap is reached
  return [slug, ...list].slice(0, WATCHLIST_MAX);
}

export function readRaw(): string | null {
  try {
    return window.localStorage.getItem(WATCHLIST_KEY);
  } catch {
    return null;
  }
}

export function writeWatchlist(list: string[]): void {
  try {
    window.localStorage.setItem(WATCHLIST_KEY, JSON.stringify(list));
  } catch {
    return;
  }
  window.dispatchEvent(new Event(WATCHLIST_EVENT));
}
