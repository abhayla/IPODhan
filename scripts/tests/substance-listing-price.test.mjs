// Listing price is the exchange's opening price (row E-listing-price-open): a row carrying an opening price from an
// exchange file must not publish another number as its listing price. Fibe 17 Dec 2026: open 175.10, close 193.00.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkListingPerformance } from '../lib/substance-checks.mjs';

test('the close stored as listing price beside an opening price is a violation', () => {
  assert.match(checkListingPerformance({ listing_price: '193.00', listing_open_price: '175.10', listing_gain_percent: '7.82' }), /not the opening price/);
});
test('the opening price passes, and a row with no exchange open is judged as before', () => {
  assert.equal(checkListingPerformance({ listing_price: '175.10', listing_open_price: '175.10', listing_gain_percent: '-2.18' }), null);
  assert.equal(checkListingPerformance({ listing_price: '193.00', listing_open_price: null, listing_gain_percent: '7.82' }), null);
});
