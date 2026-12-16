'use client';

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { WATCHLIST_EVENT, parseWatchlist, readRaw, toggleSlug, writeWatchlist } from './watchlist-storage';

function subscribe(cb: () => void) {
  window.addEventListener(WATCHLIST_EVENT, cb);
  window.addEventListener('storage', cb);
  return () => {
    window.removeEventListener(WATCHLIST_EVENT, cb);
    window.removeEventListener('storage', cb);
  };
}

/** Snapshot is the raw string, so React compares by value and the parsed list stays stable. */
export function useWatchlist() {
  const raw = useSyncExternalStore(subscribe, readRaw, () => null);
  const slugs = useMemo(() => parseWatchlist(raw), [raw]);
  const toggle = useCallback((slug: string) => writeWatchlist(toggleSlug(parseWatchlist(readRaw()), slug)), []);
  return { slugs, toggle };
}
