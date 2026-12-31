// The P/E, EPS after the issue and price to book tiles are recomputed from the stored filing figures (R-group14 W6).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readTiles, checkValuationTiles, valuationLine } from '../ops/valuation-tile-check.mjs';

const captured = readFileSync(new URL('./fixtures/valuation-tile-conceptia-staging-2026-12-24.html', import.meta.url), 'utf8');
// The other tiles are the same card with another title and value.
const card = (title, value) => captured.replaceAll('Price-to-Earnings (P/E), FY2026', title).replace('9.45x', value);

// Profit 800 lakh on 96,41,600 shares after the issue: EPS 8.30, P/E 9.76 at Rs 81; NAV 30 gives 2.70x.
const page = {
  ipo: { slug: 'x-ltd', priceRangeMin: 77, priceRangeMax: 81 },
  ipoDetails: { sharesPostIssue: 9_641_600 },
  valuationFigures: [
    { fiscalYear: 2025, basis: 'RESTATED', periodEnd: '2025-03-31', unit: 'LAKH', pat: '500', nav: '25', epsDiluted: '6' },
    { fiscalYear: 2026, basis: 'RESTATED', periodEnd: '2026-03-31', unit: 'LAKH', pat: '800', nav: '30', epsDiluted: '8.57' },
    { fiscalYear: 2027, basis: 'RESTATED', periodEnd: '2026-09-30', unit: 'LAKH', pat: '900', nav: '40', epsDiluted: '9' },
  ],
};
const right = [
  card('Price-to-Earnings (P/E), FY2026, restated', '8.98x to 9.45x'),
  card('EPS after the issue, FY2026, restated', '₹8.30'),
  card('P/E after the issue, FY2026, restated', '9.76x'),
  card('Price to book, FY2026, restated', '2.57x to 2.70x'),
].join('');
const today = '2026-12-24';

test('the captured tile is read with its year and its upper figure', () => {
  assert.deepEqual(readTiles(captured), { pe: { year: 2026, value: 9.45 } });
});

test('tiles that follow from the stored figures pass', () => {
  assert.deepEqual(checkValuationTiles(page, right, today), { checked: 4, mismatches: [] });
});

test('a tile that does not follow from the figures is named with both values', () => {
  const wrong = right.replace('2.57x to 2.70x', '3.24x').replace('₹8.30', '₹5.19');
  assert.deepEqual(checkValuationTiles(page, wrong, today).mismatches, [
    'x-ltd EPS after the issue FY2026: page 5.19, figures give 8.30',
    'x-ltd price to book FY2026: page 3.24, figures give 2.70',
  ]);
});

test('a tile from another year, or with no figure behind it, is a mismatch', () => {
  const stale = card('Price-to-Earnings (P/E), FY2025', '13.50x');
  assert.deepEqual(checkValuationTiles(page, stale, today).mismatches, ['x-ltd P/E: page names FY2025, the latest full year stored is FY2026']);
  const bare = { ...page, valuationFigures: [] };
  assert.deepEqual(checkValuationTiles(bare, captured, today).mismatches, ['x-ltd P/E FY2026: page 9.45, no stored figure supports it']);
});

test('a blank tile is allowed: a guard may have refused the figure', () => {
  assert.deepEqual(checkValuationTiles(page, '<p>no tiles</p>', today), { checked: 0, mismatches: [] });
});

test('the line fails on a mismatch, a failed read, or an API that gives no figures', () => {
  assert.equal(valuationLine({ checked: 3, ipos: 2, mismatches: [], failed: 0, without: 0 }), 'valuation tiles: 3 agree on 2 live IPOs');
  assert.match(valuationLine({ checked: 3, ipos: 2, mismatches: ['a'], failed: 0, without: 0 }), /1 of 3 differ/);
  assert.match(valuationLine({ checked: 0, ipos: 2, mismatches: [], failed: 0, without: 2 }), /NOT CHECKED \(the API gave no statement figures for 2 of 2/);
  assert.match(valuationLine({ checked: 0, ipos: 2, mismatches: [], failed: 2, without: 0 }), /NOT CHECKED \(2 of 2 pages could not be read/);
});

test('a printed P/E within 1% of our division is not a mismatch (OD-392)', () => {
  // 81 / 8.57 = 9.45; a document that divides by the unrounded EPS can print 9.52.
  const printed = card('Price-to-Earnings (P/E), FY2026, restated', '9.52x');
  assert.deepEqual(checkValuationTiles(page, printed, today).mismatches, []);
});
