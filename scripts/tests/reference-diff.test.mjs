// Self-test for scripts/lib/reference-diff.mjs on rows captured from the live
// Chittorgarh report 82 endpoint on 2026-12-12 (fixtures/chittorgarh-report82-2026-12-12.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { statedIsoDate, parseReport82Row, nameKey, indexSiteRows, matchSiteRow, compareRow, summarize, siteInvariants, registrarBlankRows, lotBlankRows, faceValueBlankRows, lotEconomicsRows, issuePriceBandRows, parseKpiPage, kpiStaleRows, failureItems, diffAgainstBaseline, fieldCountDelta, coverageShrank, worseThan, guardExitCode, smeSplit, summarizeSmeSplit, newStoredNetLegs, attachReferencePages, kpiCoverageShortfall, siteValueSuffixes } from '../lib/reference-diff.mjs';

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

test('a single printed price is compared with the stored issue price, not the band cap (E-cmp-capvsfinal)', () => {
  const site = { segment: 'MAINBOARD', openDate: null, closeDate: null, priceRangeMin: 166, priceRangeMax: 176, issueSize: '6463700000' };
  assert.equal(field(compareRow(ref('Travelstack Tech IPO'), site), 'priceMax').verdict, 'differ');
  assert.equal(field(compareRow(ref('Travelstack Tech IPO'), site, undefined, 175), 'priceMax').verdict, 'match');
  assert.equal(field(compareRow(ref('Travelstack Tech IPO'), site, undefined, 170), 'priceMax').verdict, 'differ');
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

test('a blank leg is not counted against the site when the list cannot state it: reserved part with both legs', () => {
  const r = { ...ref('Dasra Healthcare IPO'), freshIssueCr: 12.14, ofsIssueCr: 3.23, firmReservationCr: 0.82 };
  const blank = compareRow(r, { segment: 'SME' }, { issueType: 'BOOK_BUILDING', freshIssue: null, ofsIssue: null });
  assert.equal(field(blank, 'freshIssueCr').verdict, 'blank_on_reference');
  assert.equal(field(blank, 'ofsIssueCr').verdict, 'blank_on_reference');
  // A figure the site does hold (from the document) is still compared.
  const doc = compareRow(r, { segment: 'SME' }, { issueType: 'BOOK_BUILDING', freshIssue: '129600000', ofsIssue: '50000000' });
  assert.equal(field(doc, 'freshIssueCr').verdict, 'match');
  assert.equal(field(doc, 'ofsIssueCr').verdict, 'differ');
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
    'open_after_close:a', 'listing_not_after_close:b', 'listed_without_listing_date:c', 'date_blank_with_page:c',
    'date_blank_with_page:d', 'duplicate_reference_page:d',
  ]);
  // OD-203: an UPCOMING row with a page, or a row with both dates, is not named.
  assert.deepEqual(siteInvariants([
    { slug: 'u', status: 'UPCOMING', verifierUrl: 'https://www.chittorgarh.com/ipo/u-ipo/8/' },
    { slug: 'half', status: 'CLOSED', openDate: '2026-12-01', verifierUrl: 'https://www.chittorgarh.com/ipo/h-ipo/9/' },
    { slug: 'nopage', status: 'CLOSED' },
  ]).map((x) => `${x.check}:${x.slug}`), ['date_blank_with_page:half']);
});

test('summary names the IPOs, never a bare count', () => {
  const s = summarize([
    { name: 'A IPO', siteSlug: null, fields: [] },
    { name: 'B IPO', siteSlug: 'b', fields: [{ field: 'openDate', reference: '2026-12-16', site: '2027-03-19', verdict: 'differ' }] },
  ]);
  assert.deepEqual(s.missingOnSite, ['A IPO']);
  assert.deepEqual(s.byField.openDate.differ, [{ name: 'B IPO', reference: '2026-12-16', site: '2027-03-19' }]);
});

const row = (refSlug, name, fields = [], over = {}) => ({ refSlug, name, siteSlug: `${refSlug}-site`, detailError: null, fields, ...over });
const differ = (field, reference, site) => ({ field, reference, site, verdict: 'differ' });
const blank = (field, reference) => ({ field, reference, site: null, verdict: 'blank_on_site' });
const ok = (field) => ({ field, reference: 1, site: 1, verdict: 'match' });
const report = (results, invariants = [], coverage = { referenceRows: 400, siteRows: 900 }) => ({ results, invariants, coverage });
const base = () => report(
  [
    row('alpha-ipo', 'Alpha IPO', [], { siteSlug: null }),
    row('beta-ipo', 'Beta IPO', [differ('issueSizeCr', 10, 12), ok('openDate')]),
    row('gamma-ipo', 'Gamma IPO', [blank('issueType', 'FIXED_PRICE')]),
  ],
  [{ check: 'listed_without_listing_date', slug: 'delta-ltd', detail: 'status LISTED' }]
);

test('baseline: a fixed item is FIXED, a moved value is CHANGED and stays the same open item', () => {
  const now = base();
  now.results[0].siteSlug = 'alpha-site';
  now.results[1].fields[0].site = 9000;
  const d = diffAgainstBaseline(now, base());
  assert.deepEqual(d.added, []);
  assert.deepEqual(d.fixed, ['missing | alpha-ipo']);
  assert.deepEqual(d.changed, ['issueSizeCr differ | beta-ipo: site value was 12, now 9000']);
  assert.equal(d.same, 3);
});

test('baseline: a new missing IPO, field difference, blank, unread detail and broken invariant are each NEW', () => {
  const now = base();
  now.results.push(row('epsilon-ipo', 'Epsilon IPO', [], { siteSlug: null }));
  now.results[2].fields.push(differ('issueSizeCr', 1, 2), blank('openDate', '2026-12-01'));
  now.results[1].detailError = 'HTTP 500';
  now.invariants.push({ check: 'listing_not_after_close', slug: 'zeta-ltd', detail: 'x' });
  const d = diffAgainstBaseline(now, base());
  assert.deepEqual(d.added, ['invariant listing_not_after_close | zeta-ltd', 'issueSizeCr differ | gamma-ipo', 'missing | epsilon-ipo', 'openDate blank | gamma-ipo', 'unread | beta-ipo']);
  assert.deepEqual(d.newIpos, []);
});

test('baseline: a reworded display name is the same item; two issues sharing a name stay two items', () => {
  const now = base();
  now.results[1].name = 'Beta Limited IPO';
  assert.deepEqual(diffAgainstBaseline(now, base()).added, []);
  const twins = report([row('omega-ipo', 'Omega IPO', [differ('openDate', 'a', 'b')]), row('omega-ipo-2', 'Omega IPO', [])]);
  const swapped = report([row('omega-ipo', 'Omega IPO', []), row('omega-ipo-2', 'Omega IPO', [differ('openDate', 'a', 'b')])]);
  assert.deepEqual(diffAgainstBaseline(swapped, twins).added, ['openDate differ | omega-ipo-2']);
});

test('baseline: an IPO first compared after the baseline is listed as a NEW IPO, not as worsened fields', () => {
  const now = base();
  now.results.push(row('newco-ipo', 'Newco IPO', [differ('issueSizeCr', 5, 6), blank('lotSize', 100)]));
  now.results.push(row('lostco-ipo', 'Lostco IPO', [], { siteSlug: null }));
  now.results.push(row('brokenco-ipo', 'Brokenco IPO', [], { detailError: 'HTTP 500' }));
  now.results[1].fields.push(differ('openDate', 'a', 'b'));
  const d = diffAgainstBaseline(now, base());
  assert.deepEqual(d.added, ['missing | lostco-ipo', 'openDate differ | beta-ipo', 'unread | brokenco-ipo']);
  assert.deepEqual(d.newIpos, [{ ipo: 'newco-ipo', label: 'Newco IPO', items: ['issueSizeCr differ | newco-ipo', 'lotSize blank | newco-ipo'] }]);
});

test('baseline: an IPO that was compared before and fails on a new field stays a worsened field', () => {
  const now = base();
  now.results[0].fields.push(differ('openDate', 'a', 'b'));
  const d = diffAgainstBaseline(now, base());
  assert.deepEqual(d.added, ['openDate differ | alpha-ipo']);
  assert.deepEqual(d.newIpos, []);
});

test('baseline: an IPO that left the comparison is NOT-COMPARED, never FIXED', () => {
  const now = base();
  now.results.splice(1, 1);
  const d = diffAgainstBaseline(now, base());
  assert.deepEqual(d.fixed, []);
  assert.deepEqual(d.notCompared, ['issueSizeCr differ | beta-ipo']);
});

test('baseline: an empty or older-shaped baseline makes every failing item NEW, never a crash', () => {
  assert.equal(diffAgainstBaseline(base(), {}).added.length, failureItems(base()).size);
  assert.deepEqual(diffAgainstBaseline({}, base()).added, []);
});

test('coverage: a run that read far fewer reference or site rows than the accepted one is refused', () => {
  assert.deepEqual(coverageShrank(base(), base()), []);
  assert.deepEqual(coverageShrank(report([], [], { referenceRows: 200, siteRows: 900 }), base()), ['referenceRows: 200 now, 400 in the accepted run']);
  assert.deepEqual(coverageShrank(report([], [], { referenceRows: 400, siteRows: 100 }), base()), ['siteRows: 100 now, 900 in the accepted run']);
  assert.equal(coverageShrank({ results: [] }, base()).length, 2);
  assert.deepEqual(coverageShrank(base(), { results: [] }), []);
});

test('no-worse-than is by identity: fixing three and breaking three others is worse', () => {
  assert.deepEqual(worseThan(base(), base()), []);
  const prod = base();
  prod.results[1].fields = [differ('openDate', 'a', 'b')];
  assert.deepEqual(worseThan(base(), prod), ['issueSizeCr differ | beta-ipo (Beta IPO)']);
});

test('no-worse-than: a wrong field on an IPO the other slot does not have is not counted; a missing IPO and an invariant are', () => {
  const prod = base();
  prod.results[1].siteSlug = null;
  prod.results[1].fields = [];
  prod.results[0].siteSlug = 'alpha-site';
  prod.invariants = [];
  assert.deepEqual(worseThan(base(), prod), ['invariant listed_without_listing_date | delta-ltd (delta-ltd)', 'missing | alpha-ipo (Alpha IPO)']);
});

test('the duplicate-page invariant is keyed by page, whichever row the list returned second', () => {
  const a = report([], [{ check: 'duplicate_reference_page', slug: 'x-ltd', detail: 'same Chittorgarh page 77 as y-ltd' }]);
  const b = report([], [{ check: 'duplicate_reference_page', slug: 'y-ltd', detail: 'same Chittorgarh page 77 as x-ltd' }]);
  assert.deepEqual(worseThan(a, b), []);
});

test('guard exit code tells a baseline failure from a worse-than failure', () => {
  assert.deepEqual([[0, 0], [2, 0], [0, 5], [1, 1]].map(([baselineNew, worse]) => guardExitCode({ baselineNew, worse })), [0, 1, 3, 4]);
});

import { applyExceptions } from '../lib/reference-diff.mjs';
test('an exception excuses only the recorded site value, before it expires, with evidence', () => {
  const res = [{ name: 'A', refSlug: 'a-ipo', siteSlug: 'a', fields: [{ field: 'issueSizeCr', reference: 100, site: 90, verdict: 'differ' }] }];
  const ex = { ipo: 'a-ipo', field: 'issueSizeCr', site: 90, reason: 'prospectus states 90', evidence: 'DOC prospectus p.4', expires: '2027-01-31' };
  assert.equal(applyExceptions(res, [ex], '2026-12-13').results[0].fields[0].verdict, 'excepted');
  assert.equal(applyExceptions(res, [{ ...ex, site: 91 }], '2026-12-13').results[0].fields[0].verdict, 'differ');
  assert.equal(applyExceptions(res, [{ ...ex, expires: '2026-12-01' }], '2026-12-13').results[0].fields[0].verdict, 'differ');
  const noEvidence = applyExceptions(res, [{ ...ex, evidence: '' }], '2026-12-13');
  assert.equal(noEvidence.results[0].fields[0].verdict, 'differ');
  assert.equal(noEvidence.bad.length, 1);
});

test('registrarBlankRows names opened IPOs with no registrar and skips UPCOMING', () => {
  const v = registrarBlankRows([
    { slug: 'a', status: 'LISTED', registrar: null },
    { slug: 'b', status: 'CLOSED', registrar: '  ' },
    { slug: 'c', status: 'OPEN', registrar: 'Maashitla Securities Private Limited' },
    { slug: 'd', status: 'UPCOMING', registrar: null },
  ]);
  assert.deepEqual(v.map((x) => x.slug), ['a', 'b']);
  assert.equal(v[0].check, 'registrar_blank');
});

test('lotBlankRows names CLOSED and LISTED IPOs with no lot size and skips the rest', () => {
  const v = lotBlankRows([
    { slug: 'a', status: 'LISTED', lotSize: null },
    { slug: 'b', status: 'CLOSED', lotSize: 0 },
    { slug: 'c', status: 'CLOSED', lotSize: 94 },
    { slug: 'd', status: 'UPCOMING', lotSize: null },
  ]);
  assert.deepEqual(v.map((x) => x.slug), ['a', 'b']);
  assert.equal(v[0].check, 'lot_blank');
});

test('faceValueBlankRows names opened IPOs with no face value and skips UPCOMING (OD-243)', () => {
  const v = faceValueBlankRows([
    { slug: 'a', status: 'LISTED', faceValue: null },
    { slug: 'b', status: 'OPEN', faceValue: 0 },
    { slug: 'c', status: 'CLOSED', faceValue: 2 },
    { slug: 'd', status: 'UPCOMING', faceValue: null },
  ]);
  assert.deepEqual(v.map((x) => x.slug), ['a', 'b']);
  assert.equal(v[0].check, 'face_value_blank');
});

import { issuerAddressRows } from '../lib/reference-diff.mjs';
test('issuerAddressRows names opened IPOs with no address and any PIN that is not six digits', () => {
  const v = issuerAddressRows([
    { slug: 'a', status: 'LISTED', companyAddress: null, companyPincode: null },
    { slug: 'b', status: 'UPCOMING', companyAddress: null, companyPincode: null },
    { slug: 'c', status: 'CLOSED', companyAddress: '1 Main Rd, Pune', companyPincode: '411057' },
    { slug: 'd', status: 'CLOSED', companyAddress: '2 Main Rd', companyPincode: '41105' },
    { slug: 'e', status: 'OPEN', companyAddress: '3 Main Rd', companyPincode: '011057' },
  ]);
  assert.deepEqual(v.map((x) => `${x.check}|${x.slug}`), ['issuer_address_blank|a', 'issuer_pincode_implausible|d', 'issuer_pincode_implausible|e']);
});

test('lotEconomicsRows names closed or listed IPOs whose lot x cap breaks the SEBI window of their segment (real prod rows 14 Dec 2026)', () => {
  const v = lotEconomicsRows([
    { slug: 'om-power-transmission-ltd', status: 'LISTED', segment: 'MAINBOARD', lotSize: 100, priceRangeMax: 175 },
    { slug: 'narmadesh-brass-industries-ltd', status: 'LISTED', segment: 'SME', lotSize: 100, priceRangeMax: 515 },
    { slug: 'runwal-enterprises-ltd', status: 'LISTED', segment: 'MAINBOARD', lotSize: 49, priceRangeMax: 302 },
    { slug: 'dove-soft-ltd', status: 'LISTED', segment: 'SME', lotSize: 1200, priceRangeMax: 111 },
    { slug: 'blank-lot', status: 'LISTED', segment: 'SME', lotSize: null, priceRangeMax: 50 },
    { slug: 'no-segment', status: 'LISTED', segment: null, lotSize: 100, priceRangeMax: 5 },
    { slug: 'open-one', status: 'OPEN', segment: 'MAINBOARD', lotSize: 1, priceRangeMax: 5 },
  ]);
  assert.deepEqual(v.map((x) => x.slug), ['om-power-transmission-ltd', 'narmadesh-brass-industries-ltd']);
  assert.equal(v[0].check, 'lot_economics_window');
});

test('LOT_WINDOW agrees with SEBI_RETAIL_WINDOW in packages/shared (parity, P-E-fl-lot-5)', async () => {
  const { readFileSync } = await import('node:fs');
  const { LOT_WINDOW } = await import('../lib/reference-diff.mjs');
  const src = readFileSync(new URL('../../packages/shared/src/utils/ipo-field-checks.ts', import.meta.url), 'utf8');
  const main = /MAINBOARD:\s*\{\s*min:\s*([\d_]+),\s*max:\s*([\d_]+)\s*\}/.exec(src);
  const sme = /SME:\s*\{\s*min:\s*([\d_]+)/.exec(src);
  assert.ok(main && sme);
  assert.equal(LOT_WINDOW.MAINBOARD.min, Number(main[1].replace(/_/g, '')));
  assert.equal(LOT_WINDOW.MAINBOARD.max, Number(main[2].replace(/_/g, '')));
  assert.equal(LOT_WINDOW.SME.min, Number(sme[1].replace(/_/g, '')));
});

import { nseDetailTickSizeBlankRows } from '../lib/reference-diff.mjs';
test('nseDetailTickSizeBlankRows judges NSE-listed mainboard IPOs that are open or closed within 30 days', () => {
  const now = new Date('2026-12-14T00:00:00Z');
  const base = { segment: 'MAINBOARD', exchanges: ['BSE', 'NSE'], closeDate: '2026-12-11', tickSize: null };
  const v = nseDetailTickSizeBlankRows([
    { ...base, slug: 'open-blank', status: 'OPEN' },
    { ...base, slug: 'closed-recent-blank', status: 'CLOSED' },
    { ...base, slug: 'closed-old', status: 'CLOSED', closeDate: '2026-10-01' },
    { ...base, slug: 'open-filled', status: 'OPEN', tickSize: 1 },
    { ...base, slug: 'listing-exchanges-only', status: 'OPEN', exchanges: null, listingExchanges: ['NSE', 'BSE'] },
    { ...base, slug: 'bse-only', status: 'OPEN', exchanges: ['BSE'] },
    { ...base, slug: 'sme', status: 'OPEN', segment: 'SME' },
    { ...base, slug: 'upcoming', status: 'UPCOMING' },
  ], now);
  assert.deepEqual(v.map((x) => x.slug), ['open-blank', 'closed-recent-blank', 'listing-exchanges-only']);
});

test('issue price outside the stored band is named per slug (Runwal cap 302 under issue price 305)', () => {
  const rows = issuePriceBandRows([
    { slug: 'runwal-enterprises-ltd', status: 'LISTED', priceRangeMin: 290, priceRangeMax: 302, issuePrice: 305 },
    { slug: 'global-ocean-logistics-inda-ltd', status: 'LISTED', priceRangeMin: 74, priceRangeMax: 74, issuePrice: 78 },
    { slug: 'dove-soft-ltd', status: 'LISTED', priceRangeMin: 104, priceRangeMax: 111, issuePrice: 110 },
    { slug: 'open-one', status: 'OPEN', priceRangeMin: 100, priceRangeMax: 110, issuePrice: 120 },
    { slug: 'no-price', status: 'LISTED', priceRangeMin: 100, priceRangeMax: 110, issuePrice: null },
  ]);
  assert.deepEqual(rows.map((r) => r.slug), ['runwal-enterprises-ltd', 'global-ocean-logistics-inda-ltd']);
  assert.equal(rows[0].check, 'issue_price_outside_band');
});

test('Transline placeholder open date is not a stated date (16 Dec 2026), a midnight date is', () => {
  const row = { Company: '<a href="https://www.chittorgarh.com/ipo/transline-technologies-ipo/2575/">Transline Technologies IPO</a>', '~IPO': 'Transline Technologies IPO', 'Opening Date': '', 'Closing Date': '', '~Issue_Open_Date': '2027-03-26T12:42:50.000Z', '~IssueCloseDate': '' };
  const p = parseReport82Row(row);
  assert.equal(p.openDate, null);
  assert.equal(statedIsoDate('22-Dec-2026', '2026-12-22T00:00:00.000Z'), '2026-12-22');
  assert.equal(statedIsoDate('', '2025-12-04T00:00:00.000Z'), '2025-12-04');
});

// OD-235: the same ISIN and an open date within a day is the same issue when the names differ (ICICI Prudential AMC).
test('matchSiteRow: an ISIN match with an open date within a day finds the row when the names differ', () => {
  const site = { slug: 'icici-prudential-asset-management-company-ltd', companyName: 'ICICI Prudential Asset Management Company Limited', isin: 'INE346A01027', openDate: '2025-12-11', verifierUrl: null };
  const index = indexSiteRows([site]);
  const ref = { name: 'ICICI Prudential Asset Management (ICICI Prudential AMC) IPO', compareName: 'ICICI Prudential Asset Management Co.Ltd. IPO', refSlug: 'icici-prudential-amc-ipo', isin: 'INE346A01027', openDate: '2025-12-12' };
  assert.equal(matchSiteRow(ref, index).slug, site.slug);
  assert.equal(matchSiteRow({ ...ref, isin: 'INE000A01010' }, index), null, 'a different ISIN is no match');
  assert.equal(matchSiteRow({ ...ref, openDate: '2026-03-01' }, index), null, 'a re-listed offering with a far open date is no match');
  assert.equal(matchSiteRow({ ...ref, isin: null }, index), null, 'no ISIN on the reference row: name only');
  const bound = indexSiteRows([{ ...site, verifierUrl: 'https://www.chittorgarh.com/ipo/other-ipo/1/' }]);
  assert.equal(matchSiteRow(ref, bound), null, 'a site row bound to a different Chittorgarh issue is refused');
});
test('parseReport82Row carries a well-formed ISIN only', () => {
  assert.equal(parseReport82Row({ Company: '', '~isin': ' ine346a01027 ' }).isin, 'INE346A01027');
  assert.equal(parseReport82Row({ Company: '', '~isin': 'bad' }).isin, null);
});

// OD-240 (E-fin-kpi-stale): real KPI and valuation cards captured from the live Chittorgarh page of Integris Medtech on 2026-12-16.
const kpiHtml = readFileSync(join(here, 'fixtures', 'chittorgarh-integris-kpi-2026-12-16.html'), 'utf8');

test('parseKpiPage reads the KPI and valuation cards of a live page', () => {
  const p = parseKpiPage(kpiHtml);
  // the latest 31-March column (12.63, 7.47), not the Jun 30 stub period
  assert.deepEqual(p.roe, [12.63]);
  assert.deepEqual(p.ronw, [7.47]);
  assert.deepEqual(p.debtToEquity, [0.36]);
  assert.deepEqual(p.preIpoEps, [26.92]);
  assert.deepEqual(p.postIpoEps, [14.51]);
});

test('parseKpiPage returns null rows for a page with no KPI table', () => {
  const p = parseKpiPage('<html>nothing</html>');
  assert.equal(p.roe, null);
  assert.equal(p.preIpoEps, null);
});

test('kpiStaleRows names the Integris values stored before the RHP (5.35, 1.48, 6.52) and not the matching ones', () => {
  const page = parseKpiPage(kpiHtml);
  const v = kpiStaleRows([
    { slug: 'integris-medtech-ltd', status: 'LISTED', stored: { roe: '5.35', ronw: '1.48', debtToEquity: '0.36', preIpoEps: '6.52' }, page },
    { slug: 'ok-ltd', status: 'LISTED', stored: { roe: '12.63', ronw: '7.47', debtToEquity: '0.36', preIpoEps: '26.92' }, page },
  ]);
  assert.equal(v.length, 1);
  assert.equal(v[0].check, 'kpi_stale_vs_chittorgarh');
  assert.equal(v[0].slug, 'integris-medtech-ltd');
  assert.match(v[0].detail, /roe stored 5.35, page 12.63/);
  assert.match(v[0].detail, /preIpoEps stored 6.52, page 26.92/);
});

test('kpiStaleRows: no ROE row falls back to RoNW; open IPOs, blank stored values and unread pages are not judged', () => {
  const noRoe = { roe: null, ronw: [7.47], debtToEquity: null, preIpoEps: null, postIpoEps: null };
  assert.equal(kpiStaleRows([{ slug: 'a', status: 'LISTED', stored: { roe: '7.47' }, page: noRoe }]).length, 0);
  assert.equal(kpiStaleRows([{ slug: 'a', status: 'LISTED', stored: { roe: '9' }, page: noRoe }]).length, 1);
  assert.equal(kpiStaleRows([{ slug: 'b', status: 'OPEN', stored: { roe: '9' }, page: noRoe }]).length, 0);
  assert.equal(kpiStaleRows([{ slug: 'c', status: 'LISTED', stored: { roe: null }, page: noRoe }]).length, 0);
  assert.equal(kpiStaleRows([{ slug: 'd', status: 'LISTED', stored: { roe: '9' }, page: null }]).length, 0);
});

test('count delta: a blank count that rose only because IPOs were created after the baseline is NEW ENTITY, not WORSE', () => {
  const earlier = report([row('alpha-ipo', 'Alpha IPO', [blank('freshIssueCr', 10)]), row('beta-ipo', 'Beta IPO')]);
  const now = report([
    row('alpha-ipo', 'Alpha IPO', [blank('freshIssueCr', 10)]),
    row('beta-ipo', 'Beta IPO', [blank('ofsIssueCr', 5)]),
    row('newco-ipo', 'Newco IPO', [blank('freshIssueCr', 7)]),
    row('newco2-ipo', 'Newco2 IPO', [blank('freshIssueCr', 8)]),
  ]);
  assert.deepEqual(fieldCountDelta(now, earlier), [
    { field: 'freshIssueCr', kind: 'blank', before: 1, after: 3, worse: [], newEntities: ['newco-ipo', 'newco2-ipo'] },
    { field: 'ofsIssueCr', kind: 'blank', before: 0, after: 1, worse: ['beta-ipo'], newEntities: [] },
  ]);
});

test('count delta: a fall or no change prints nothing; a baseline that compared nothing has no NEW ENTITY', () => {
  const earlier = report([row('alpha-ipo', 'Alpha IPO', [blank('freshIssueCr', 10)])]);
  assert.deepEqual(fieldCountDelta(report([row('alpha-ipo', 'Alpha IPO')]), earlier), []);
  assert.deepEqual(fieldCountDelta(earlier, earlier), []);
  const empty = report([]);
  assert.deepEqual(fieldCountDelta(earlier, empty), [{ field: 'freshIssueCr', kind: 'blank', before: 0, after: 1, worse: ['alpha-ipo'], newEntities: [] }]);
});

test('count delta: a worsened IPO is printed even when a fixed one keeps the count level or lower (E-redteam-count-offset)', () => {
  const earlier = report([
    row('alpha-ipo', 'Alpha IPO', [blank('freshIssueCr', 10)]),
    row('beta-ipo', 'Beta IPO'),
    row('gamma-ipo', 'Gamma IPO', [blank('ofsIssueCr', 1)]),
    row('delta-ipo', 'Delta IPO', [blank('ofsIssueCr', 2)]),
  ]);
  const now = report([
    row('alpha-ipo', 'Alpha IPO'),
    row('beta-ipo', 'Beta IPO', [blank('freshIssueCr', 10), blank('ofsIssueCr', 3)]),
    row('gamma-ipo', 'Gamma IPO'),
    row('delta-ipo', 'Delta IPO'),
  ]);
  assert.deepEqual(fieldCountDelta(now, earlier), [
    { field: 'freshIssueCr', kind: 'blank', before: 1, after: 1, worse: ['beta-ipo'], newEntities: [] },
    { field: 'ofsIssueCr', kind: 'blank', before: 2, after: 1, worse: ['beta-ipo'], newEntities: [] },
  ]);
});

// PR 2077's rule: on SME rows report 82 prints each leg WITHOUT the market maker part.
const smeRef = (over) => ({ segment: 'SME', freshIssueCr: 12.14, ofsIssueCr: 0, firmReservationCr: 0.81, ...over });

test('smeSplit: a single SME leg stored as the net figure is named; the full figure or a mainboard row is not', () => {
  assert.deepEqual(smeSplit(smeRef(), { freshIssue: '121400000', ofsIssue: null }), { storedNet: ['freshIssueCr'], blankTwoLeg: false });
  assert.deepEqual(smeSplit(smeRef({ freshIssueCr: 0, ofsIssueCr: 12.14 }), { freshIssue: null, ofsIssue: '121400000' }), { storedNet: ['ofsIssueCr'], blankTwoLeg: false });
  assert.equal(smeSplit(smeRef(), { freshIssue: '129500000', ofsIssue: null }), null);
  assert.equal(smeSplit(smeRef(), { freshIssue: null, ofsIssue: null }), null);
  assert.equal(smeSplit(smeRef({ segment: 'MAINBOARD' }), { freshIssue: '121400000' }), null);
  assert.equal(smeSplit(smeRef({ firmReservationCr: 0 }), { freshIssue: '121400000' }), null);
  assert.equal(smeSplit(smeRef({ firmReservationCr: 0.04 }), { freshIssue: '121400000' }), null, 'reserved part inside rounding: net and full cannot be told apart');
  assert.equal(smeSplit(smeRef(), undefined), null);
});

test('smeSplit: two SME legs: blank is counted on its own, a stored net pair is named', () => {
  const two = smeRef({ freshIssueCr: 12.14, ofsIssueCr: 3.23, firmReservationCr: 0.82 });
  assert.deepEqual(smeSplit(two, { freshIssue: null, ofsIssue: null }), { storedNet: [], blankTwoLeg: true });
  assert.deepEqual(smeSplit(two, { freshIssue: '129600000', ofsIssue: null }), { storedNet: [], blankTwoLeg: true });
  assert.deepEqual(smeSplit(two, { freshIssue: '121400000', ofsIssue: '32300000' }), { storedNet: ['freshIssueCr', 'ofsIssueCr'], blankTwoLeg: false });
  assert.equal(smeSplit(two, { freshIssue: '129600000', ofsIssue: '32300000' }), null, 'the reserved part sits in the fresh leg');
});

const splitReport = (rows, extra = {}) => ({ results: rows.map((r) => ({ refSlug: r, siteSlug: r, fields: [] })), ...extra });

test('smeSplit standing counts: identities listed, never a failing item; NEW only against a baseline that holds the list', () => {
  const results = [
    { name: 'A', refSlug: 'a', smeSplit: { storedNet: ['freshIssueCr'], blankTwoLeg: false } },
    { name: 'B', refSlug: 'b', smeSplit: { storedNet: [], blankTwoLeg: true } },
    { name: 'C', refSlug: 'c' },
  ];
  const summary = summarizeSmeSplit(results);
  assert.deepEqual(summary, { storedNet: ['freshIssueCr | a'], blankTwoLeg: ['b'] });
  const now = splitReport(['a', 'b'], { smeSplit: summary });
  assert.equal(failureItems(now).size, 0);
  assert.deepEqual(newStoredNetLegs(now, splitReport(['a', 'b'])), [], 'a baseline written before this count regresses nothing');
  assert.deepEqual(newStoredNetLegs(now, splitReport(['a'], { smeSplit: { storedNet: ['freshIssueCr | a'], blankTwoLeg: [] } })), []);
  assert.deepEqual(newStoredNetLegs(now, splitReport(['a'], { smeSplit: { storedNet: [], blankTwoLeg: [] } })), ['freshIssueCr | a']);
});

// PR 2067 removed the page link from the public API: the guard must still find each IPO's page and must not pass on nothing.
const siteRow = (over) => ({ slug: 'x-ltd', companyName: 'X Ltd', status: 'LISTED', openDate: '2026-09-01', closeDate: '2026-09-03', isin: null, ...over });
const refRow = (name, slug, id, over = {}) => ({ name, refSlug: slug, refId: id, compareName: '', isin: null, openDate: '2026-09-01', ...over });

test('a site row without a page link takes it from the reference row, across spacing and name suffixes', () => {
  const refs = [refRow('Ecofuel Systems India IPO', 'ecofuel-systems-india-ipo', '2060'), refRow('Rays of Belief IPO', 'rays-of-belief-ipo', '2787')];
  const rows = attachReferencePages([
    siteRow({ slug: 'ecofuel-systems-india', companyName: 'Eco Fuel Systems (India) Limited' }),
    siteRow({ slug: 'rays-of-belief-ltd', companyName: 'Rays of Belief Limited- For Profit Social Enterprise' }),
    siteRow({ slug: 'unrelated-ltd', companyName: 'Unrelated Ltd' }),
  ], refs);
  assert.equal(rows[0].verifierUrl, 'https://www.chittorgarh.com/ipo/ecofuel-systems-india-ipo/2060/');
  assert.equal(rows[1].verifierUrl, 'https://www.chittorgarh.com/ipo/rays-of-belief-ipo/2787/');
  assert.equal(rows[2].verifierUrl, undefined);
  assert.equal(matchSiteRow(refs[1], indexSiteRows(rows)).slug, 'rays-of-belief-ltd');
});

test('an earlier offer of the same company does not take the new page, and two rows of one issue are still reported', () => {
  const refs = [refRow('X IPO', 'x-ipo', '9')];
  assert.equal(attachReferencePages([siteRow({ openDate: '2024-01-10' })], refs)[0].verifierUrl, undefined);
  const twins = attachReferencePages([siteRow({ slug: 'x-ltd' }), siteRow({ slug: 'x', companyName: 'X Limited' })], refs);
  assert.ok(siteInvariants(twins).some((v) => v.check === 'duplicate_reference_page'));
});

test('a KPI check that judged nothing fails', () => {
  assert.match(kpiCoverageShortfall({ total: 402, judged: 0 }), /judged 0 of 402/);
  assert.equal(kpiCoverageShortfall({ total: 403, judged: 400 }), null);
  assert.equal(kpiCoverageShortfall({ total: 0, judged: 0 }), null);
});

test('D223: a handful of current pages is not judged by share, but a total wipe-out still fails', () => {
  assert.equal(kpiCoverageShortfall({ total: 6, judged: 4 }), null);
  assert.equal(kpiCoverageShortfall({ total: 2, judged: 0 }), null);
  assert.match(kpiCoverageShortfall({ total: 6, judged: 0 }), /judged 0 of 6/);
  assert.match(kpiCoverageShortfall({ total: 20, judged: 15 }), /judged 15 of 20/);
});

test('the listing date is the shown one, not the hidden ~ListingDate (F-253, Hannah Joseph)', () => {
  const rows = JSON.parse(readFileSync(new URL('../../scraper/tests/fixtures/chittorgarh-report82-listing-date-rows.json', import.meta.url), 'utf8'));
  const hannah = parseReport82Row(rows.find((r) => r['~URLRewrite_Folder_Name'] === 'hannah-joseph-ipo'));
  assert.equal(hannah.listingDate, '2026-02-02');
});

test('a differing or invariant item carries the value the site shows, so a moved wrong value is visible', () => {
  const suffix = siteValueSuffixes({
    results: [{ refSlug: 'a-ipo', siteSlug: 'a', name: 'A IPO', fields: [
      { field: 'closeDate', verdict: 'differ', reference: '2026-10-01', site: '2026-10-09' },
      { field: 'lot', verdict: 'blank_on_site', reference: 6 },
    ] }],
    invariants: [{ check: 'lot_economics_window', slug: 'a-ltd', detail: 'lot 100 x cap 340' }, { check: 'duplicate_reference_page', slug: 'b', detail: 'same Chittorgarh page 7 as c' }],
  });
  assert.equal(suffix.get('closeDate differ | a-ipo'), ' [site: "2026-10-09"]');
  assert.equal(suffix.get('closeDate differ | a-ipo (A IPO)'), ' [site: "2026-10-09"]');
  assert.equal(suffix.get('invariant lot_economics_window | a-ltd'), ' [site: "lot 100 x cap 340"]');
  assert.equal(suffix.get('lot blank | a-ipo'), undefined);
  assert.equal(suffix.get('invariant duplicate_reference_page | page 7'), undefined);
});

// D223: only open, upcoming and closed-within-7-days IPOs are compared. These run the real script.
const WIN_NOW = '2027-01-15T06:00:00Z';
const winRef = (slug, open, close, size = '100.00') => ({
  Company: `<a href="/ipo/${slug}/1/">${slug}</a>`, '~IPO': slug, '~URLRewrite_Folder_Name': slug,
  'Opening Date': open, '~Issue_Open_Date': `${open}T00:00:00`, 'Closing Date': close, '~IssueCloseDate': `${close}T00:00:00`,
  'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': size,
});
const winSite = (slug, status, openDate, closeDate, issueSize = 1000000000) => ({ slug, companyName: slug, status, openDate, closeDate, listingDate: null, issueSize, verifierUrl: null });
const WIN_IPOS = [
  ['closed-eight-days', 'CLOSED', '2027-01-05', '2027-01-07'],
  ['closed-seven-days', 'CLOSED', '2027-01-06', '2027-01-08'],
  ['open-now', 'OPEN', '2027-01-14', '2027-01-18'],
  ['opens-later', 'UPCOMING', '2027-01-25', '2027-01-27'],
];
const winWorld = (change = (r) => r) => ({
  now: WIN_NOW,
  report82: WIN_IPOS.map(([s, , o, c]) => winRef(s, o, c)),
  site: WIN_IPOS.map(([s, st, o, c]) => change(winSite(s, st, o, c))),
});

function runScript(w, extra = []) {
  const dir = mkdtempSync(join(tmpdir(), 'refdiff-'));
  const file = join(dir, 'world.json');
  writeFileSync(file, JSON.stringify(w));
  const out = join(dir, 'out.json');
  // install-order-ok: the preload and the audit script import node builtins and local lib files only
  const run = spawnSync(process.execPath, ['--import', pathToFileURL(join(here, 'fixtures', 'reference-diff-fake-fetch.mjs')).href, join(here, '..', 'audit-reference-diff.mjs'), '--base', 'https://slot.test', '--json', out, ...extra], { env: { ...process.env, FAKE_REFERENCE: file }, encoding: 'utf8' });
  const report = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null;
  return { code: run.status, report, log: `${run.stdout}${run.stderr}`, out, dir };
}

test('D223: closed 8 days ago is left out; closed 7 days ago, open and upcoming are in', () => {
  const { code, report, log } = runScript(winWorld());
  assert.equal(code, 0, log);
  assert.deepEqual(report.results.map((r) => r.name).sort(), ['closed-seven-days', 'open-now', 'opens-later']);
  assert.equal(report.window.since, '2027-01-08');
});

test('D223: a whole-site invariant of an old IPO is not judged, the same one on a current IPO is', () => {
  const w = winWorld();
  w.site.push({ ...winSite('old-twin', 'LISTED', '2026-03-01', '2026-03-03'), listingDate: null });
  w.site.push({ ...winSite('new-twin', 'CLOSED', '2027-01-09', '2027-01-12'), listingDate: '2027-01-10' });
  const checks = runScript(w).report.invariants.map((v) => `${v.check} ${v.slug}`);
  assert.equal(checks.some((c) => c.includes('old-twin')), false, checks.join(', '));
  assert.ok(checks.includes('listing_not_after_close new-twin'), checks.join(', '));
});

test('D223: a planted wrong value on a current IPO turns the run red', () => {
  const clean = runScript(winWorld());
  const wrong = runScript(winWorld((r) => (r.slug === 'open-now' ? { ...r, issueSize: 5550000000 } : r)), ['--baseline', clean.out]);
  assert.equal(wrong.code, 1, wrong.log);
  assert.match(wrong.log, /NEW {2}issueSizeCr differ \| open-now/);
});

test('D223: no current IPO in the list fails, it never passes', () => {
  const w = winWorld();
  w.report82 = [winRef('long-ago', '2026-06-01', '2026-06-03')];
  const { code, log } = runScript(w);
  assert.equal(code, 2, log);
  assert.match(log, /no open, upcoming or recently closed IPO/);
});

test('D223: IPOs leaving the window do not count as a run that compared less', () => {
  const before = runScript(winWorld());
  const later = { ...winWorld(), now: '2027-01-20T06:00:00Z' };
  const after = runScript(later, ['--baseline', before.out]);
  assert.equal(after.code, 0, after.log);
  assert.equal(after.report.results.some((r) => r.name === 'closed-seven-days'), false);
});

test('D223: one of ten current IPOs vanishing from the reference turns the run red by name, and can be accepted', () => {
  const ten = () => {
    const ids = Array.from({ length: 10 }, (_, i) => `open-${i}`);
    return { now: WIN_NOW, report82: ids.map((s) => winRef(s, '2027-01-14', '2027-01-18')), site: ids.map((s) => winSite(s, 'OPEN', '2027-01-14', '2027-01-18')) };
  };
  const before = runScript(ten());
  const w = ten();
  w.report82 = w.report82.filter((r) => r['~IPO'] !== 'open-3');
  const after = runScript(w, ['--baseline', before.out]);
  assert.equal(after.code, 1, after.log);
  assert.match(after.log, /NEW {2}not_compared \| open-3/);
  assert.equal(runScript(w, ['--baseline', after.out]).code, 0);
});

test('D223: the first windowed run reads an old 400-day baseline without a coverage failure', () => {
  const now = runScript(winWorld());
  const old = { ...now.report, window: undefined, coverage: { referenceRows: 410, siteRows: 4 } };
  const oldFile = join(now.dir, 'old.json');
  writeFileSync(oldFile, JSON.stringify(old));
  const run = runScript(winWorld(), ['--baseline', oldFile]);
  assert.equal(run.code, 0, run.log);
});
