import { describe, expect, it } from 'vitest';
import { CURRENT_QUOTE_MAX_AGE_MS, servedCurrentQuotes, withServedQuotes } from './current-quote';

const now = new Date('2026-12-18T09:00:00Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

describe('servedCurrentQuotes (OD-246)', () => {
  it('serves a quote with a fresh as-of, NSE first as the headline', () => {
    const r = servedCurrentQuotes(
      { currentPriceBse: 101, currentPriceNse: 100, currentPriceBseAsOf: hoursAgo(2), currentPriceNseAsOf: hoursAgo(1), currentGainPercent: '12.50' , shareActionExDate: null},
      now,
    );
    expect(r).toEqual({
      priceBse: 101,
      priceNse: 100,
      priceBseAsOf: hoursAgo(2).toISOString(),
      priceNseAsOf: hoursAgo(1).toISOString(),
      price: 100,
      asOf: hoursAgo(1).toISOString(),
      gainPercent: 12.5,
    });
  });

  it('blanks a quote that has no as-of (written by report 25 before the job owned it)', () => {
    const r = servedCurrentQuotes({ currentPriceBse: 101, currentPriceNse: 100, currentGainPercent: '12.50' , shareActionExDate: null}, now);
    expect(r).toEqual({ priceBse: null, priceNse: null, priceBseAsOf: null, priceNseAsOf: null, price: null, asOf: null, gainPercent: null });
  });

  it('blanks only the exchange whose as-of is older than the limit; the other still serves', () => {
    const old = new Date(now.getTime() - CURRENT_QUOTE_MAX_AGE_MS - 60_000);
    const r = servedCurrentQuotes(
      { currentPriceBse: 101, currentPriceNse: 100, currentPriceBseAsOf: hoursAgo(3), currentPriceNseAsOf: old, currentGainPercent: 5 , shareActionExDate: null},
      now,
    );
    expect(r.priceNse).toBeNull();
    expect(r.priceBse).toBe(101);
    expect(r.price).toBe(101);
    expect(r.asOf).toBe(hoursAgo(3).toISOString());
  });

  it('serves a Friday-close quote on Monday morning (weekend gap is inside the limit)', () => {
    const r = servedCurrentQuotes({ currentPriceNse: 100, currentPriceNseAsOf: hoursAgo(66), currentGainPercent: 1 , shareActionExDate: null}, now);
    expect(r.price).toBe(100);
  });

  it('refuses an as-of ahead of now and reads a UTC text timestamp', () => {
    expect(servedCurrentQuotes({ currentPriceNse: 100, currentPriceNseAsOf: new Date(now.getTime() + 3_600_000), shareActionExDate: null }, now).price).toBeNull();
    expect(servedCurrentQuotes({ currentPriceNse: 100, currentPriceNseAsOf: '2026-12-18 08:30:00', shareActionExDate: null }, now).asOf).toBe('2026-12-18T08:30:00.000Z');
  });

  it('serves nothing for a missing row', () => {
    expect(servedCurrentQuotes(null, now).price).toBeNull();
  });
});

describe('withoutJobOwnedQuotes (OD-246)', () => {
  it('drops the six job-owned columns and keeps every other field', async () => {
    const { withoutJobOwnedQuotes } = await import('./current-quote');
    const out = withoutJobOwnedQuotes({
      ipoId: 'a', listingPrice: 120, currentPrice: 1, currentPriceBse: 2, currentPriceNse: 3,
      currentPriceBseAsOf: new Date(), currentPriceNseAsOf: new Date(), currentGainPercent: '4',
    });
    expect(out).toEqual({ ipoId: 'a', listingPrice: 120 });
  });
});

describe('headline price picks the newer as-of (W2)', () => {
  const row = (nseH: number, bseH: number) => ({
    currentPriceNse: 100, currentPriceBse: 110,
    currentPriceNseAsOf: hoursAgo(nseH), currentPriceBseAsOf: hoursAgo(bseH), currentGainPercent: '5', shareActionExDate: null,
  });

  it('takes BSE when its quote is newer than NSE', () => {
    const r = servedCurrentQuotes(row(30, 1), now);
    expect(r.price).toBe(110);
    expect(r.asOf).toBe(hoursAgo(1).toISOString());
  });

  it('takes NSE when its quote is newer', () => {
    expect(servedCurrentQuotes(row(1, 30), now).price).toBe(100);
  });

  it('on a tie takes NSE', () => {
    expect(servedCurrentQuotes(row(2, 2), now).price).toBe(100);
  });
});

describe('a price an admin holds (requirement 1.29)', () => {
  const quote = { currentPriceNse: 100, currentPriceNseAsOf: hoursAgo(1), currentGainPercent: '25.00', shareActionExDate: null };

  it('wins over a fresh exchange quote, with no time when the admin gave none', () => {
    const r = servedCurrentQuotes({ ...quote, heldPrice: { price: '111.00', asOf: null, issuePrice: '80' } }, now);
    expect(r).toMatchObject({ price: 111, asOf: null, gainPercent: 38.75 });
  });

  it('replaces only the exchange column it holds', () => {
    const r = servedCurrentQuotes({ ...quote, heldPrice: { price: 111, asOf: null, issuePrice: 80, bse: { price: 111, asOf: null } } }, now);
    expect(r).toMatchObject({ priceBse: 111, priceBseAsOf: null, priceNse: 100 });
  });

  it('never reaches an API row as a field of its own', () => {
    const r = withServedQuotes({ ...quote, heldPrice: { price: 111, asOf: null, issuePrice: 80 } }, now);
    expect(r).not.toHaveProperty('heldPrice');
    expect(r?.currentPrice).toBe(111);
  });
});
