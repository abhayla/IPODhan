import { describe, it, expect } from 'vitest';
import { parseWatchlist, toggleSlug, WATCHLIST_MAX } from '@/lib/watchlist/watchlist-storage';
import { cardDetail, type WatchlistCandidate } from '@/components/watchlist/MyIposStrip';

describe('watchlist storage', () => {
  it('survives missing, corrupt and wrong-shaped values', () => {
    expect(parseWatchlist(null)).toEqual([]);
    expect(parseWatchlist('{not json')).toEqual([]);
    expect(parseWatchlist('{"a":1}')).toEqual([]);
    expect(parseWatchlist('[1,null,"ok-slug","OK SLUG","<script>","ok-slug"]')).toEqual(['ok-slug']);
  });

  it('toggles on and off, newest first, and caps the list', () => {
    expect(toggleSlug([], 'a-ltd')).toEqual(['a-ltd']);
    expect(toggleSlug(['b-ltd', 'a-ltd'], 'a-ltd')).toEqual(['b-ltd']);
    const full = Array.from({ length: WATCHLIST_MAX }, (_, i) => `s${i}`);
    const next = toggleSlug(full, 'new-one');
    expect(next).toHaveLength(WATCHLIST_MAX);
    expect(next[0]).toBe('new-one');
    expect(toggleSlug(full, 'Bad Slug')).toBe(full);
  });
});

describe('My IPOs card detail', () => {
  const c: WatchlistCandidate = {
    slug: 'a', companyName: 'A', status: 'OPEN', openDate: '2026-12-16', closeDate: '2026-12-18', listingDate: null, totalSubscription: 3.456,
  };
  it('shows only stored values', () => {
    expect(cardDetail(c)).toBe('16 Dec to 18 Dec · 3.46x subscribed');
    expect(cardDetail({ ...c, status: 'UPCOMING', totalSubscription: null })).toBe('16 Dec to 18 Dec');
    expect(cardDetail({ ...c, openDate: null, totalSubscription: null })).toBeNull();
    expect(cardDetail({ ...c, status: 'LISTED', listingDate: '2026-12-26' })).toBe('Listed 26 Dec');
  });
});
