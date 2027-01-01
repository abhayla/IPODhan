// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createElement } from 'react';
import { MyIposStrip, cardDetail } from '@/components/watchlist/MyIposStrip';

describe('MyIposStrip server render', () => {
  it('keeps the reserve class on the server so the pre-paint script can hold the space', () => {
    const html = renderToString(createElement(MyIposStrip, { candidates: [] }));
    expect(html).toContain('class="my-ipos-slot"');
    expect(html).toContain('data-testid="my-ipos-slot"');
    expect(html).toContain('data-has-watchlist');
  });

  it('shows no cards and no heading when nothing is saved', () => {
    const html = renderToString(createElement(MyIposStrip, { candidates: [] }));
    expect(html).not.toContain('My IPOs');
  });
});

describe('cardDetail', () => {
  const c = { slug: 'a', companyName: 'A', status: 'OPEN', openDate: '2026-12-18', closeDate: '2026-12-22', listingDate: null, totalSubscription: 3.456 };
  it('shows the window and subscription only from stored values', () => {
    expect(cardDetail(c)).toBe('18 Dec to 22 Dec · 3.46x subscribed');
    expect(cardDetail({ ...c, openDate: null, totalSubscription: null })).toBeNull();
  });
  it('states when a figure that can still change was read, and claims no time without one', () => {
    expect(cardDetail({ ...c, totalSubscriptionAsAt: '2026-12-21T11:30:00Z' })).toBe('18 Dec to 22 Dec · 3.46x subscribed as at 5:00 PM, 21 Dec');
    expect(cardDetail({ ...c, totalSubscriptionAsAt: null })).toBe('18 Dec to 22 Dec · 3.46x subscribed');
  });
  it('shows the listing date for a listed IPO', () => {
    expect(cardDetail({ ...c, status: 'LISTED', listingDate: '2025-01-10' })).toBe('Listed 10 Jan');
  });
});
