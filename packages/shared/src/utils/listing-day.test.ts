import { describe, expect, it } from 'vitest';
import { keepExchangeListingDay, servedListingDay } from './listing-day';

// Fibe, listed 17 Dec 2026. Stored by the aggregator: its day-1 CLOSE as the listing price. BSE's file: open 175.10.
const aggregator = { listingPrice: 193, listingGainPercent: '7.82', listingOpenPrice: null, listingClosePrice: null, issuePrice: 179 };
const exchange = { listingPrice: 175.1, listingGainPercent: '-2.18', listingOpenPrice: '175.10', listingClosePrice: '193.00', issuePrice: 179 };

describe('servedListingDay', () => {
  it('serves nothing for a price no exchange file row backs', () => {
    expect(servedListingDay(aggregator)).toMatchObject({ listingPrice: null, listingGainPercent: null, listingClosePrice: null, issuePrice: 179 });
  });
  it('serves the open as listing price, with the close and the gain', () => {
    expect(servedListingDay(exchange)).toMatchObject({ listingPrice: 175.1, listingGainPercent: '-2.18', listingClosePrice: '193.00' });
  });
  it('passes a missing row through', () => {
    expect(servedListingDay(null)).toBeNull();
    expect(servedListingDay(undefined)).toBeUndefined();
  });
});

describe('keepExchangeListingDay', () => {
  const report = { ipoId: 'x', listingPrice: 193, listingGainPercent: '7.82', issuePrice: 179, listingDate: '2026-12-17' };
  it('an aggregator write cannot put its close back over an exchange price', () => {
    expect(keepExchangeListingDay(exchange, report)).toEqual({ ipoId: 'x', listingDate: '2026-12-17' });
  });
  it('a row with no exchange price takes the write as it is', () => {
    expect(keepExchangeListingDay(aggregator, report)).toEqual(report);
    expect(keepExchangeListingDay(undefined, report)).toEqual(report);
  });
  it('an exchange write (it carries the open) goes through', () => {
    const next = { ipoId: 'x', listingPrice: 177.95, listingOpenPrice: '177.95', listingGainPercent: '-0.59' };
    expect(keepExchangeListingDay(exchange, next)).toEqual(next);
  });
});

// Dove Soft: opened 110.30 before any issue price was sourced, so the gain was left blank.
describe('keepExchangeListingDay: an issue price that arrives later', () => {
  const noGain = { listingPrice: 110.3, listingGainPercent: null, listingOpenPrice: '110.30' };
  it('fills the blank issue price and works the gain from the stored open', () => {
    expect(keepExchangeListingDay(noGain, { ipoId: 'x', listingPrice: 110.3, issuePrice: 110 })).toEqual({
      ipoId: 'x', issuePrice: 110, listingGainPercent: '0.27',
    });
  });
  it('never replaces the issue price of a row that already has a gain', () => {
    expect(keepExchangeListingDay(exchange, { ipoId: 'x', issuePrice: 185 })).toEqual({ ipoId: 'x' });
  });
});
