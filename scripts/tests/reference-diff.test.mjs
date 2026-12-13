// Self-test for scripts/lib/reference-diff.mjs on rows captured from the live
// Chittorgarh report 82 endpoint on 2026-12-12 (fixtures/chittorgarh-report82-2026-12-12.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseReport82Row, nameKey, indexSiteRows, matchSiteRow, compareRow, summarize, siteInvariants, failureKeys, diffAgainstBaseline, failureCounts, worseThan } from '../lib/reference-diff.mjs';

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

test('a tentative listing date is not a stated one', () => {
  // Live rows: Anjali has a blank displayed cell and a filled ~ListingDate; Travelstack is listed.
  assert.equal(ref('Anjali Labtech IPO').listingDate, null);
  assert.equal(ref('Svatantra Microfin IPO').listingDate, null);
  assert.match(ref('Travelstack Tech IPO').listingDate, /^2026-12-\d\d$/);
  const badged = parseReport82Row({ 'Listing Date': '16-Dec-2026<span class="badge">T</span>', '~ListingDate': '2026-12-16T00:00:00.000Z' });
  assert.equal(badged.listingDate, null);
});

test('the name fallback refuses a site row bound to a different Chittorgarh issue', () => {
  const index = indexSiteRows([
    { slug: 'old', companyName: 'Dasra Healthcare Ltd.', verifierUrl: 'https://www.chittorgarh.com/ipo/dasra-healthcare-fpo/99/' },
  ]);
  assert.equal(matchSiteRow(ref('Dasra Healthcare IPO'), index), null);
});

test('matches on the reference compare name when the short name differs', () => {
  const index = indexSiteRows([{ slug: 'x', companyName: 'Anjali Labtech Limited', verifierUrl: null }]);
  assert.equal(matchSiteRow({ ...ref('Anjali Labtech IPO'), name: 'Anjali IPO' }, index).slug, 'x');
});

test('a reference leg of zero against nothing stored is a match', () => {
  const r = { ...ref('Dasra Healthcare IPO'), ofsIssueCr: 0 };
  const fields = compareRow(r, { segment: 'SME' }, { issueType: 'BOOK_BUILDING', freshIssue: '690800000', ofsIssue: null });
  assert.equal(field(fields, 'ofsIssueCr').verdict, 'match');
});

test('whole-site invariants name the broken rows', () => {
  const v = siteInvariants([
    { slug: 'a', openDate: '2027-03-19', closeDate: '2026-12-18', status: 'UPCOMING' },
    { slug: 'b', openDate: '2026-05-01', closeDate: '2026-05-07', listingDate: '2026-02-16', status: 'LISTED' },
    { slug: 'c', status: 'LISTED', verifierUrl: 'https://www.chittorgarh.com/ipo/c-ipo/7/' },
    { slug: 'd', status: 'CLOSED', verifierUrl: 'https://www.chittorgarh.com/ipo/c-ipo/7/' },
    { slug: 'ok', openDate: '2026-12-01', closeDate: '2026-12-03', listingDate: '2026-12-08', status: 'LISTED' },
  ]);
  assert.deepEqual(v.map((x) => `${x.check}:${x.slug}`), [
    'open_after_close:a', 'listing_not_after_close:b', 'listed_without_listing_date:c', 'duplicate_reference_page:d',
  ]);
});

test('summary names the IPOs, never a bare count', () => {
  const s = summarize([
    { name: 'A IPO', siteSlug: null, fields: [] },
    { name: 'B IPO', siteSlug: 'b', fields: [{ field: 'openDate', reference: '2026-12-16', site: '2027-03-19', verdict: 'differ' }] },
  ]);
  assert.deepEqual(s.missingOnSite, ['A IPO']);
  assert.deepEqual(s.byField.openDate.differ, [{ name: 'B IPO', reference: '2026-12-16', site: '2027-03-19' }]);
});

const report = (over = {}) => ({
  summary: {
    missingOnSite: ['Alpha IPO'],
    detailReadFailed: [],
    byField: {
      issueSizeCr: { match: 5, differ: [{ name: 'Beta IPO', reference: 10, site: 12 }], blank_on_site: [], blank_on_reference: 0 },
      issueType: { match: 5, differ: [], blank_on_site: [{ name: 'Gamma IPO', reference: 'FIXED_PRICE' }], blank_on_reference: 0 },
    },
  },
  invariants: [{ check: 'listed_without_listing_date', slug: 'delta-ltd', detail: 'status LISTED' }],
  ...over,
});

test('baseline: an item that was already failing is SAME even when its numbers moved; a fixed one is GONE', () => {
  const now = report();
  now.summary.byField.issueSizeCr.differ[0].site = 14;
  now.summary.missingOnSite = [];
  const d = diffAgainstBaseline(now, report());
  assert.deepEqual(d.added, []);
  assert.deepEqual(d.gone, ['missing | Alpha IPO']);
  assert.equal(d.same, 3);
});

test('baseline: a new missing IPO, field difference, blank and broken invariant are each NEW by name', () => {
  const now = report();
  now.summary.missingOnSite.push('Epsilon IPO');
  now.summary.byField.issueSizeCr.differ.push({ name: 'Gamma IPO', reference: 1, site: 2 });
  now.summary.byField.openDate = { match: 0, differ: [], blank_on_site: [{ name: 'Beta IPO', reference: '2026-12-01' }], blank_on_reference: 0 };
  now.invariants.push({ check: 'listing_not_after_close', slug: 'zeta-ltd', detail: 'x' });
  assert.deepEqual(diffAgainstBaseline(now, report()).added, [
    'invariant listing_not_after_close | zeta-ltd', 'issueSizeCr differ | Gamma IPO', 'missing | Epsilon IPO', 'openDate blank | Beta IPO',
  ]);
});

test('baseline: an empty or older-shaped baseline makes every failing item NEW, never a crash', () => {
  assert.equal(diffAgainstBaseline(report(), {}).added.length, failureKeys(report()).size);
  assert.deepEqual(diffAgainstBaseline({}, report()).added, []);
});

test('no-worse-than: more failures in a group, or an invariant the other slot does not break, is worse', () => {
  assert.deepEqual(failureCounts(report()), { missing: 1, issueSizeCr: 1, issueType: 1, invariants: 1 });
  assert.deepEqual(worseThan(report(), report()), []);
  const prod = report({ invariants: [{ check: 'listing_not_after_close', slug: 'other-ltd', detail: 'x' }] });
  prod.summary.missingOnSite = ['Alpha IPO', 'Eta IPO'];
  prod.summary.byField.issueType.blank_on_site = [];
  assert.deepEqual(worseThan(report(), prod), ['invariant listed_without_listing_date | delta-ltd: broken here, not there', 'issueType: 1 here, 0 there']);
});
