// Self-test for scripts/lib/reference-diff.mjs on rows captured from the live
// Chittorgarh report 82 endpoint on 2026-12-12 (fixtures/chittorgarh-report82-2026-12-12.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseReport82Row, nameKey, indexSiteRows, matchSiteRow, compareRow, summarize } from '../lib/reference-diff.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const rows = JSON.parse(readFileSync(join(here, 'fixtures', 'chittorgarh-report82-2026-12-12.json'), 'utf8'));
const ref = (name) => parseReport82Row(rows.find((r) => r['~IPO'] === name));
const field = (fields, name) => fields.find((f) => f.field === name);

test('parses a live book-built row with a band', () => {
  const r = ref('Svatantra Microfin IPO');
  assert.equal(r.refSlug, 'svatantra-microfin-ipo');
  assert.equal(r.segment, 'MAINBOARD');
  assert.equal(r.issueType, 'BOOK_BUILDING');
  assert.equal(r.openDate, '2026-12-16');
  assert.equal(r.closeDate, '2026-12-18');
  assert.deepEqual([r.priceMin, r.priceMax], [104, 110]);
  assert.equal(r.issueSizeCr, 2116.21);
});

test('parses a live fixed-price SME row', () => {
  const r = ref('Meta Tech Ventures IPO');
  assert.equal(r.segment, 'SME');
  assert.equal(r.issueType, 'FIXED_PRICE');
  assert.deepEqual([r.priceMin, r.priceMax], [77, 77]);
});

test('name key ignores the IPO label and Ltd. suffix', () => {
  assert.equal(nameKey('Svatantra Microfin IPO'), nameKey('Svatantra Microfin Ltd.'));
});

test('matches by the Chittorgarh slug in verifierUrl, then by name', () => {
  const site = [
    { slug: 'a', companyName: 'Renamed Co', verifierUrl: 'https://www.chittorgarh.com/ipo/svatantra-microfin-ipo/3220/' },
    { slug: 'b', companyName: 'Travelstack Tech Limited', verifierUrl: null },
  ];
  const index = indexSiteRows(site);
  assert.equal(matchSiteRow(ref('Svatantra Microfin IPO'), index).slug, 'a');
  assert.equal(matchSiteRow(ref('Travelstack Tech IPO'), index).slug, 'b');
  assert.equal(matchSiteRow(ref('Dasra Healthcare IPO'), index), null);
});

test('flags the Svatantra class: wrong open date, impossible pair, wrong size, blank fresh/OFS', () => {
  const site = { segment: 'MAINBOARD', openDate: '2027-03-19', closeDate: '2026-12-18', listingDate: '2026-12-23', priceRangeMin: 104, priceRangeMax: 110, issueSize: '30000000000.00' };
  const fields = compareRow(ref('Svatantra Microfin IPO'), site, { issueType: 'BOOK_BUILDING', freshIssue: null, ofsIssue: null });
  assert.equal(field(fields, 'openDate').verdict, 'differ');
  assert.equal(field(fields, 'closeDate').verdict, 'match');
  assert.equal(field(fields, 'issueSizeCr').verdict, 'differ');
  assert.equal(field(fields, 'freshIssueCr').verdict, 'blank_on_site');
  assert.equal(field(fields, 'ofsIssueCr').verdict, 'blank_on_site');
  assert.equal(field(fields, 'openAfterClose').verdict, 'differ');
});

test('a priced book-built issue is not compared on the band floor', () => {
  const site = { segment: 'MAINBOARD', openDate: null, closeDate: null, priceRangeMin: 166, priceRangeMax: 175, issueSize: '6463700000' };
  const fields = compareRow(ref('Travelstack Tech IPO'), site);
  assert.equal(field(fields, 'priceMin').verdict, 'blank_on_reference');
  assert.equal(field(fields, 'priceMax').verdict, 'match');
  assert.equal(field(fields, 'issueSizeCr').verdict, 'match');
});

test('a fixed-price issue with no stored price is blank on site for both ends', () => {
  const fields = compareRow(ref('Meta Tech Ventures IPO'), { segment: 'SME', priceRangeMin: null, priceRangeMax: null, issueSize: null });
  assert.equal(field(fields, 'priceMin').verdict, 'blank_on_site');
  assert.equal(field(fields, 'priceMax').verdict, 'blank_on_site');
});

test('SME fresh issue read gross from the document matches the net report figure plus the firm reservation', () => {
  const r = { ...ref('Dasra Healthcare IPO') };
  assert.equal(r.freshIssueCr, 69.08);
  assert.ok(Math.abs(r.firmReservationCr - 3.67) < 0.001);
  const gross = compareRow(r, { segment: 'SME' }, { issueType: 'BOOK_BUILDING', freshIssue: '727500000', ofsIssue: null });
  assert.equal(field(gross, 'freshIssueCr').verdict, 'match');
  const wrong = compareRow(r, { segment: 'SME' }, { issueType: 'BOOK_BUILDING', freshIssue: '800000000', ofsIssue: null });
  assert.equal(field(wrong, 'freshIssueCr').verdict, 'differ');
});

test('summary names the IPOs, never a bare count', () => {
  const s = summarize([
    { name: 'A IPO', siteSlug: null, fields: [] },
    { name: 'B IPO', siteSlug: 'b', fields: [{ field: 'openDate', reference: '2026-12-16', site: '2027-03-19', verdict: 'differ' }] },
  ]);
  assert.deepEqual(s.missingOnSite, ['A IPO']);
  assert.deepEqual(s.byField.openDate.differ, [{ name: 'B IPO', reference: '2026-12-16', site: '2027-03-19' }]);
});
