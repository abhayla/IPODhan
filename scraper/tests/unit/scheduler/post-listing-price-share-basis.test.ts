/**
 * Waterways Leisure Tourism split its share 10 to 1, ex 25 Aug 2026 (BSE daily files, scrip 544802). From that day no
 * new-basis price and no change since issue may be set beside the issue price of 808 (row E-split-first-week-gap).
 */
import { describe, expect, it } from 'vitest';
import { offIssueScale, priceSinceListing, type DailyClose } from '@ipodhan/shared/utils/price-since-listing';
import { guardPriceRead, type PriceCandidate } from '../../../src/scheduler/post-listing-price';

const row = (date: string, open: number, high: number, low: number, close: number, prevClose: number): DailyClose => ({
  date, exchange: 'BSE', high: Math.max(high, open), low, close, prevClose, volume: 100,
});
const aug21 = row('2026-08-21', 929, 987, 929, 976.6, 909.95);
const aug24 = row('2026-08-24', 986.85, 1053, 954.1, 1042.2, 976.6);
const aug25 = row('2026-08-25', 102.9, 107.5, 101.3, 104.3, 1042.2);

const candidate = (dailyCloses: DailyClose[]) =>
  ({ id: 'w', companyName: 'Waterways', isin: null, listingDate: '2026-07-01', dailyCloses }) as unknown as PriceCandidate;
const quote = (price: number, day: string) =>
  ({ kind: 'price', exchange: 'BSE', price, asOf: new Date(`${day}T06:00:00Z`), asOfText: day, calls: 1 }) as never;
const now = new Date('2026-08-26T07:00:00Z');

describe('a quote on a share basis the issue price is not on', () => {
  it('is taken while it follows the stored closes', () => {
    expect(guardPriceRead(candidate([aug21]), quote(1042.2, '2026-08-24'), now).ok).toBe(true);
    expect(offIssueScale([], 104.3, { listingDate: '2026-07-01', today: '2026-08-25' })).toBe(false);
  });
  it('is refused on the ex-date when no split is recorded yet', () => {
    expect(guardPriceRead(candidate([aug21, aug24]), quote(104.3, '2026-08-25'), now).ok).toBe(false);
  });
  it('stays refused on later days, once the fall is inside the stored closes', () => {
    expect(guardPriceRead(candidate([aug24, aug25]), quote(109.45, '2026-08-26'), now).ok).toBe(false);
  });
  it('is held for one week only, so a real move does not hide the price for long', () => {
    const later = new Date('2026-09-02T07:00:00Z');
    expect(guardPriceRead(candidate([aug24, aug25]), quote(109.45, '2026-09-02'), later).ok).toBe(true);
    // Daily files stalled for more than a week: the last close is too old to judge a quote by.
    expect(guardPriceRead(candidate([aug24]), quote(109.45, '2026-09-02'), later).ok).toBe(true);
  });
  it('is never held on listing day', () => {
    expect(offIssueScale([row('2026-07-01', 690, 722, 623.3, 667.35, 0)], 900, { listingDate: '2026-07-01', today: '2026-07-01' })).toBe(false);
  });
});

describe('the price block from the ex-date of a recorded split', () => {
  const ipo = { listingDate: '2026-08-21', issuePrice: 808, shareAction: { exDate: '2026-08-25', note: 'Share split' } };
  const listed = [{ ...aug21, prevClose: 0 }, aug24];

  it('shows the change since issue the day before', () => {
    expect(priceSinceListing(listed, { ...ipo, today: '2026-08-24' })?.changeSinceIssuePercent).not.toBeNull();
  });
  it('drops it on the ex-date, before that day has a close', () => {
    expect(priceSinceListing(listed, { ...ipo, today: '2026-08-25' })).toMatchObject({
      issuePrice: null, changeSinceIssuePercent: null, sinceListing: null, chart: null,
    });
  });
});
