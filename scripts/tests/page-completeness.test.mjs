import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pageText, readSitePage, readOtherSite, notApplicable, classify, FIELDS } from '../lib/page-completeness.mjs';
import { WATCHED } from '../ops/scheduled-staleness.mjs';

// Real captures, 2026-12-24 (see the first line of each file).
const fx = (f) => pageText(fs.readFileSync(new URL(`./fixtures/page-completeness/${f}`, import.meta.url), 'utf8'));
const atomberg = fx('site-atomberg.html');
const utazzo = fx('site-utazzo.html');
const cg = fx('cg-atomberg.html');
const ipw = fx('ipowatch-atomberg.html');
const ctx = (over) => ({ today: '2026-12-24', segment: 'MAINBOARD', status: 'LISTED', openDate: '2026-12-11', listingDate: '2026-12-18', saleType: null, ...over });

test('a shown value is read, a generic blank label is not a value', () => {
  const r = readSitePage(atomberg);
  assert.equal(r.lotSize.value, true);
  assert.equal(r.listingPrice.value, true);
  assert.equal(r.anchorList.value, true);
  assert.deepEqual(r.marketCap, { value: false, words: 'Not available yet' });
  assert.equal(r.about.value, false);
  assert.equal(r.borrowings.value, false);
});

test('a latest-year financial cell that reads "Not available" is blank', () => {
  const r = readSitePage(atomberg);
  assert.equal(r.revenueLatest.value, false);
  assert.equal(r.ebitdaLatest.value, true);
});

test('the other sites are read by named labels only', () => {
  const c = readOtherSite(cg, 'cg');
  assert.equal(c.borrowings, true);
  assert.equal(c.about, true);
  assert.equal(c.revenueLatest, false);
  const w = readOtherSite(ipw, 'ipowatch');
  assert.equal(w.borrowings, true);
  assert.equal(w.anchorList, true);
  assert.equal(w.marketCap, false);
});

test('not applicable only where dates or the board prove it', () => {
  const upcoming = ctx({ status: 'UPCOMING', openDate: '2026-12-28', listingDate: '2027-01-04' });
  assert.match(notApplicable('listingPrice', upcoming), /not listed/);
  assert.match(notApplicable('subscriptionTimes', upcoming), /not open/);
  assert.equal(notApplicable('lotSize', upcoming), null);
  assert.equal(notApplicable('listingPrice', ctx()), null);
  assert.match(notApplicable('marketMakerName', ctx()), /mainboard/);
  assert.equal(notApplicable('marketMakerName', ctx({ segment: 'SME' })), null);
  assert.match(notApplicable('offerForSale', ctx({ saleType: 'Fresh capital' })), /fresh/);
  assert.equal(readSitePage(utazzo).lotSize.value, false);
});

test('a blank fails when any other site has a value, whatever our label says', () => {
  const blank = { value: false, words: 'Not available yet' };
  assert.equal(classify({ ours: blank, na: null, cg: true, ipw: true }), 'fail_two_sites');
  assert.equal(classify({ ours: blank, na: null, cg: false, ipw: true }), 'fail_one_site');
  assert.equal(classify({ ours: blank, na: null, cg: false, ipw: false }), 'fail_no_proof');
  assert.equal(classify({ ours: blank, na: null, cg: false, ipw: false, apiReason: 'UNCONFIRMED' }), 'fail_no_proof');
  assert.equal(classify({ ours: blank, na: null, cg: false, ipw: false, apiReason: 'NOT_IN_FILING' }), 'valid_reason');
  assert.equal(classify({ ours: blank, na: null, cg: true, ipw: false, apiReason: 'NOT_IN_FILING' }), 'fail_one_site');
  assert.equal(classify({ ours: blank, na: 'not listed yet', cg: true, ipw: false }), 'not_applicable');
  assert.equal(classify({ ours: { value: true, words: null }, na: null, cg: false, ipw: false }), 'value');
});

test('every field has a key, a block and a label', () => {
  assert.equal(new Set(FIELDS.map((f) => f.key)).size, FIELDS.length);
  for (const f of FIELDS) assert.ok(f.block && f.label && typeof f.site === 'function', f.key);
});

// Real lines from ipodhan.com/ipos/oswal-cables, 24 Dec 2026: the first version of the reader missed them.
test('promoter holding is read in the wording the page really uses', () => {
  const got = readSitePage('Promoter Holding Pre Issue\n30.37%\nPromoter Holding Post Issue\n26.42%\n');
  assert.equal(got.holdingBefore.value, true);
  assert.equal(got.holdingAfter.value, true);
});

// Real lines from live pages, 24 Dec 2026, that the first version of the reader missed.
test('lot table, subscription and lead managers are read in the wording the pages really use', () => {
  const got = readSitePage([
    '## IPO lot size', 'Application | Lots | Shares | Amount |', 'Retail | 1 to 13 | 141 to 1,833 | ₹14,946 to ₹1,94,298 |',
    '## Subscription by category', '3.75x',
    'Lead ManagersFinshore Management Services Limited',
  ].join('\n'));
  assert.equal(got.lotTable.value, true);
  assert.equal(got.subscriptionTimes.value, true);
  assert.equal(got.leadManagers.value, true);
  assert.equal(readSitePage('Registrar and lead manager\nMerchant bankers managing the IPO process\n').leadManagers.value, false);
});

test('a reservation table that prints NA for every class has no maximum allottees', () => {
  const none = 'Max Allottees |\nQIB |\n7,82,69,196 | 75.00% | 74.76% | NA |\n';
  assert.equal(readOtherSite(none, 'cg').maxAllottees, false);
  assert.equal(readOtherSite(`${none}bNII |\n1,04,35,892 | | 9.97% | 6,317 |\n`, 'cg').maxAllottees, true);
});

// A nightly check that stops running must raise its own signal (signal-ownership R3).
test('the nightly run of this check is watched for staleness', () => {
  assert.ok(WATCHED.some((w) => w.file === 'page-completeness.yml' && w.maxAgeHours === 26));
});
