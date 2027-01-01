import { describe, expect, it } from 'vitest';
import { CURRENT_QUOTE_MAX_AGE_MS, servedCurrentQuotes, withServedQuotes } from './current-quote';

const now = new Date('2026-12-18T09:00:00Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

describe('servedCurrentQuotes (OD-246)', () => {
  it('serves a quote with a fresh as-of, NSE first as the headline', () => {
    const r = servedCurrentQuotes(
      { currentPriceBse: 101, currentPriceNse: 100, currentPriceBseAsOf: hoursAgo(2), currentPriceNseAsOf: hoursAgo(1), currentGainPercent: '12.50' , listingDate: null, shareActionExDate: null},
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
    const r = servedCurrentQuotes({ currentPriceBse: 101, currentPriceNse: 100, currentGainPercent: '12.50' , listingDate: null, shareActionExDate: null}, now);
    expect(r).toEqual({ priceBse: null, priceNse: null, priceBseAsOf: null, priceNseAsOf: null, price: null, asOf: null, gainPercent: null });
  });

  it('blanks only the exchange whose as-of is older than the limit; the other still serves', () => {
    const old = new Date(now.getTime() - CURRENT_QUOTE_MAX_AGE_MS - 60_000);
    const r = servedCurrentQuotes(
      { currentPriceBse: 101, currentPriceNse: 100, currentPriceBseAsOf: hoursAgo(3), currentPriceNseAsOf: old, currentGainPercent: 5 , listingDate: null, shareActionExDate: null},
      now,
    );
    expect(r.priceNse).toBeNull();
    expect(r.priceBse).toBe(101);
    expect(r.price).toBe(101);
    expect(r.asOf).toBe(hoursAgo(3).toISOString());
  });

  it('serves a Friday-close quote on Monday morning (weekend gap is inside the limit)', () => {
    const r = servedCurrentQuotes({ currentPriceNse: 100, currentPriceNseAsOf: hoursAgo(66), currentGainPercent: 1 , listingDate: null, shareActionExDate: null}, now);
    expect(r.price).toBe(100);
  });

  it('refuses an as-of ahead of now and reads a UTC text timestamp', () => {
    expect(servedCurrentQuotes({ currentPriceNse: 100, currentPriceNseAsOf: new Date(now.getTime() + 3_600_000), listingDate: null, shareActionExDate: null }, now).price).toBeNull();
    expect(servedCurrentQuotes({ currentPriceNse: 100, currentPriceNseAsOf: '2026-12-18 08:30:00', listingDate: null, shareActionExDate: null }, now).asOf).toBe('2026-12-18T08:30:00.000Z');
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
    currentPriceNseAsOf: hoursAgo(nseH), currentPriceBseAsOf: hoursAgo(bseH), currentGainPercent: '5', listingDate: null, shareActionExDate: null,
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
  const quote = { currentPriceNse: 100, currentPriceNseAsOf: hoursAgo(1), currentGainPercent: '25.00', listingDate: null, shareActionExDate: null };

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

describe('the 90-day window and the 15-minute delay (requirement 10.7)', () => {
  // now = 18 Dec 2026 IST. Listing day is day 1 and day 90 is the last, as the price job counts.
  const quote = (listingDate: string, asOf: Date | string) => ({
    listingDate, currentPriceNse: 100, currentPriceNseAsOf: asOf, currentGainPercent: '5', shareActionExDate: null,
  });

  it('inside the window a fresh quote is current, with its gain', () => {
    const r = servedCurrentQuotes(quote('2026-09-20', hoursAgo(1)), now); // day 90
    expect(r).toMatchObject({ price: 100, gainPercent: 5 });
    expect(r.isLast).toBeUndefined();
  });

  it('inside the window a price the job stopped writing is still blank after 7 days', () => {
    expect(servedCurrentQuotes(quote('2026-09-20', hoursAgo(24 * 8)), now).price).toBeNull();
  });

  it('from day 91 the price is the last price, with no current gain, even while under 7 days old', () => {
    const r = servedCurrentQuotes(quote('2026-09-19', hoursAgo(1)), now); // day 91
    expect(r).toMatchObject({ price: 100, gainPercent: null, isLast: true, asOf: hoursAgo(1).toISOString() });
  });

  it('keeps the last price of a long-closed window with its date', () => {
    const r = servedCurrentQuotes(quote('2026-01-01', '2026-03-30 10:00:00'), now);
    expect(r).toMatchObject({ price: 100, priceNse: 100, asOf: '2026-03-30T10:00:00.000Z', isLast: true, gainPercent: null });
  });

  it('does not bring back a price the job stopped writing early in the window', () => {
    // Window 1 Jan to 31 Mar; last read 1 Feb.
    expect(servedCurrentQuotes(quote('2026-01-01', '2026-02-01 10:00:00'), now).price).toBeNull();
  });

  it('keeps a split or bonus blank after the window', () => {
    const r = servedCurrentQuotes({ ...quote('2026-01-01', '2026-03-30 10:00:00'), shareActionExDate: '2026-06-01' }, now);
    expect(r.price).toBeNull();
  });

  it('tells an API caller the delay of a current price and marks a last price', () => {
    expect(withServedQuotes(quote('2026-09-20', hoursAgo(1)), now)).toMatchObject({ currentPriceDelayMinutes: 15, currentPriceIsLast: false });
    expect(withServedQuotes(quote('2026-09-20', hoursAgo(1)), now, '2026-01-01')).toMatchObject({ currentPriceDelayMinutes: null, currentPriceIsLast: true, currentGainPercent: null });
    expect(withServedQuotes(quote('2026-01-01', '2026-03-30 10:00:00'), now)).toMatchObject({ currentPrice: 100, currentPriceDelayMinutes: null, currentPriceIsLast: true });
  });
});

describe('a price an admin holds is not a delayed exchange quote (requirement 10.7)', () => {
  const row = (listingDate: string, held: Record<string, unknown>) => ({
    listingDate, currentPriceBse: 101, currentPriceBseAsOf: hoursAgo(1), currentGainPercent: '5', shareActionExDate: null,
    heldPrice: { issuePrice: 100, price: 150, asOf: null, ...held },
  });

  it('marks a held price with no time, and gives an API caller no delay for it', () => {
    const r = row('2026-12-01', { nse: { price: 150, asOf: null } });
    expect(servedCurrentQuotes(r, now)).toMatchObject({ price: 150, asOf: null, isHeld: true, priceNseIsHeld: true });
    expect(withServedQuotes(r, now)).toMatchObject({ currentPriceDelayMinutes: null, currentPriceIsHeld: true });
  });

  it('marks a held price with an old time', () => {
    expect(withServedQuotes(row('2026-12-01', { asOf: '2026-11-05 10:00:00' }), now)).toMatchObject({ currentPriceDelayMinutes: null, currentPriceIsHeld: true });
  });

  it('marks only the held column; the exchange quote beside it stays delayed', () => {
    const r = servedCurrentQuotes(row('2026-12-01', { nse: { price: 150, asOf: null } }), now);
    expect(r).toMatchObject({ priceNse: 150, priceNseIsHeld: true, priceBse: 101 });
    expect(r.priceBseIsHeld).toBeUndefined();
  });

  it('an unheld quote carries no held mark', () => {
    expect(servedCurrentQuotes({ ...row('2026-12-01', {}), heldPrice: null }, now).isHeld).toBeUndefined();
  });
});
