import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listingPriceCoverage, listingPriceBlankRows, withStrandedClosedRows } from '../lib/listing-price-coverage.mjs';

const NOW = new Date('2026-12-14T00:00:00Z');
const row = (slug, listingDate, listingClose) => ({ slug, listingDate, listingClose });

test('production shape on 2026-12-14 fails and names the IPOs', () => {
  const rows = [
    row('integris-medtech-ltd', '2026-12-11', null), // inside the grace days: not judged
    row('foodlink-f-b-holdings-india-ltd', '2026-12-03', null),
    row('a', '2026-11-20', null),
    row('b', '2026-11-10', null),
    row('c', '2026-10-15', null),
    row('d', '2026-10-01', null),
    row('shakti-polytarp-ltd', '2026-09-22', 57.08),
  ];
  const v = listingPriceCoverage(rows, NOW);
  assert.equal(v.pass, false);
  assert.equal(v.total, 6);
  assert.equal(v.blank, 5);
  assert.match(v.detail, /5 of 6/);
  assert.match(v.detail, /foodlink-f-b-holdings-india-ltd/);
  assert.doesNotMatch(v.detail, /integris/);
});

test('a few unmatched rows are tolerated', () => {
  const rows = Array.from({ length: 20 }, (_, i) => row(`ok-${i}`, '2026-11-01', 100 + i));
  rows.push(row('never-matched', '2026-11-02', null));
  const v = listingPriceCoverage(rows, NOW);
  assert.equal(v.pass, true);
  assert.equal(v.blank, 1);
});

test('rows older than the window and rows with no date are not judged', () => {
  const rows = [row('old', '2026-01-01', null), row('nodate', null, null), row('zero', '2026-11-01', 0)];
  const v = listingPriceCoverage(rows, NOW);
  assert.equal(v.total, 1);
  assert.equal(v.pass, true); // below the minimum sample
  assert.match(v.detail, /too few/);
});

test('a zero or text price counts as blank; a numeric string counts as present', () => {
  const rows = [
    row('a', '2026-11-01', '0'), row('b', '2026-11-01', ''), row('c', '2026-11-01', '57.08'),
    row('d', '2026-11-01', 10), row('e', '2026-11-01', 11),
  ];
  const v = listingPriceCoverage(rows, NOW);
  assert.equal(v.blank, 2);
  assert.equal(v.pass, false);
});

test('garbage input does not throw', () => {
  assert.equal(listingPriceCoverage(null, NOW).pass, true);
  assert.equal(listingPriceCoverage([null, 5, {}], NOW).total, 0);
});

test('CLOSED rows past their listing date count as blank, so a full outage cannot drain the sample', () => {
  // Under OD-190 a row with no listing price never becomes LISTED: after a long outage the
  // history list holds few recent rows and the stranded ones sit in the CLOSED list.
  const closed = Array.from({ length: 6 }, (_, i) => row(`stranded-${i}`, '2026-12-01', null));
  const v = listingPriceCoverage([row('listed-ok', '2026-11-20', 50), ...closed], NOW);
  assert.equal(v.total, 7);
  assert.equal(v.blank, 6);
  assert.equal(v.pass, false);
  assert.match(v.detail, /stranded-0/);
});

test('withStrandedClosedRows adds CLOSED rows as blanks and never counts a slug twice', () => {
  const history = [row('listed-ok', '2026-11-20', 50)];
  const closed = [
    { slug: 'stranded', listingDate: '2026-12-01', listingClose: 99 },
    { slug: 'listed-ok', listingDate: '2026-11-20' },
    { slug: 'stranded', listingDate: '2026-12-01' },
    { listingDate: '2026-12-01' },
  ];
  const merged = withStrandedClosedRows(history, closed);
  assert.equal(merged.length, 2);
  assert.equal(merged[1].slug, 'stranded');
  assert.equal(merged[1].listingClose, null);
  assert.equal(withStrandedClosedRows(null, null).length, 0);
});


test('B22: listingPriceBlankRows names each blank IPO listed 4-120 days ago, and only those', () => {
  const now = new Date('2026-12-14T00:00:00Z');
  const rows = [
    { slug: 'blank-old', listingDate: '2026-10-01', listingClose: null },
    { slug: 'priced', listingDate: '2026-10-01', listingClose: 120.5 },
    { slug: 'too-new', listingDate: '2026-12-12', listingClose: null },
    { slug: 'too-old', listingDate: '2026-01-01', listingClose: null },
  ];
  const out = listingPriceBlankRows(rows, now);
  assert.deepEqual(out.map((o) => o.slug), ['blank-old']);
  assert.equal(out[0].check, 'listed_without_listing_price');
});
