import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pageText, readSitePage, readOtherSite, notApplicable, classify, parseSharedList, unknownNoteWording, REASON_TEXT, FIELDS, NOT_MEASURABLE, PASS } from '../lib/page-completeness.mjs';
import { WATCHED } from '../ops/scheduled-staleness.mjs';

// Real captures, 2026-12-24 (see the first line of each file).
const fx = (f) => pageText(fs.readFileSync(new URL(`./fixtures/page-completeness/${f}`, import.meta.url), 'utf8'));
// The day the captures were taken: the latest full financial year is read against it, not against today.
const CAPTURED = '2026-12-24';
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
  const r = readSitePage(atomberg, CAPTURED);
  assert.equal(r.revenueLatest.value, false);
  assert.equal(r.ebitdaLatest.value, true);
});

test('the other sites are read by named labels only', () => {
  const c = readOtherSite(cg, 'cg', CAPTURED);
  assert.equal(c.borrowings, true);
  assert.equal(c.about, true);
  assert.equal(c.revenueLatest, false);
  const w = readOtherSite(ipw, 'ipowatch', CAPTURED);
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

// Review of PR 2186 (W1, W3, W4): the page's own wording, an unread site, and next year's column.
test('a single-type issue is proven by the sale type the page itself shows', () => {
  assert.equal(readSitePage('Sale type\nFresh capital only\n').saleType.text, 'Fresh capital only');
  assert.match(notApplicable('offerForSale', ctx({ saleType: 'Fresh capital only' })), /fresh/);
  assert.match(notApplicable('freshIssue', ctx({ saleType: 'Offer for sale only' })), /offer for sale/);
});

test('a reason is not accepted when a comparison page could not be read', () => {
  assert.equal(classify({ ours: { value: false }, na: null, cg: false, ipw: false, apiReason: 'NOT_IN_FILING', unread: true }), 'fail_no_proof');
});

test('the latest financial year follows the date, not a typed year', () => {
  const t = 'Metric | FY2026 | FY2027 |\nTotal income (₹ Cr) | 1 | Not available |\n';
  assert.equal(readSitePage(t, '2026-12-24').totalIncomeLatest.value, true);
  assert.equal(readSitePage(t, '2027-08-01').totalIncomeLatest.value, false);
});

// Coordinator, 24 Dec: "Lead Managers Not available yet" was counted as a value. Every field, every placeholder.
test('placeholder wording is never a value, in any field', () => {
  const words = ['Not available yet', 'Not available', 'Date awaited', 'Awaited', 'To be declared', 'To be announced', 'Coming soon', 'N/A', '—', '-'];
  const shapes = [
    (w) => `Lead Managers${w}`, (w) => `Lead Managers\n${w}`, (w) => `Lead Managers appointed\n${w}`,
    (w) => `## Registrar to the issue\n${w}`, (w) => `Market maker\n${w}`, (w) => `\nPromoters\n${w}`,
    (w) => `## About the company\n${w}`, (w) => `## Competitive strengths\n${w}`, (w) => `## Objects of the issue\n${w}`,
    (w) => `## Selling shareholders\n${w}`, (w) => `## Individual Investor Allocations\n${w}`, (w) => `## Recently listed\n${w}`,
    (w) => `Sale type\n${w}`, (w) => `Lot size\n${w}`, (w) => `Market cap\n${w}`,
  ];
  for (const w of words) {
    for (const shape of shapes) {
      const got = readSitePage(shape(w));
      const hit = Object.entries(got).filter(([, v]) => v.value).map(([k]) => k);
      assert.deepEqual(hit, [], `${JSON.stringify(shape(w))} counted as ${hit}`);
    }
  }
});

// PR 2184 (OD-312) wording: blanks say why in place, and one "Not shown on this page" note lists the rest by name.
const royal = fx('site-2184-royal-packaging.html');
const list2184 = parseSharedList(fs.readFileSync(new URL('./fixtures/page-completeness/blank-reason-2184.txt', import.meta.url), 'utf8'));

test('the reason wording of a page that states why is never a value', () => {
  const r = readSitePage(royal);
  for (const key of ['lotSize', 'marketCap', 'faceValue']) assert.equal(r[key].value, false, key);
  assert.deepEqual(r.lotSize, { value: false, words: 'Not confirmed yet' });
  for (const text of Object.values(list2184.texts)) {
    assert.equal(readSitePage(`Lot size\n${text}\n`).lotSize.value, false, text);
    assert.equal(readSitePage(`Lead Managers\n${text}\n`).leadManagers.value, false, text);
  }
});

test('a field named in the "Not shown on this page" note is not read as shown', () => {
  assert.match(royal, /Shares before the issue/);
  const r = readSitePage(royal);
  for (const key of ['sharesBefore', 'marketMakerName', 'strengths']) assert.equal(r[key].value, false, key);
  assert.equal(r.priceBand.value, true);
  assert.equal(r.openDate.value, true);
});

test('unknown blank wording is a fail and is reported', () => {
  const tileRead = readSitePage('Lot size\nNot yet disclosed by the company\n').lotSize;
  assert.deepEqual(tileRead, { value: false, words: 'Not yet disclosed by the company', unknown: true });
  const note = '## Not shown on this page\nWithheld for now\nMarket cap\nNot confirmed yet\nISIN\n## Questions\n';
  assert.deepEqual(unknownNoteWording(note), ['Withheld for now']);
  assert.deepEqual(unknownNoteWording(royal), []);
});

test('the reason wording and keys come from the list the page uses', () => {
  assert.deepEqual(REASON_TEXT, list2184.texts);
  const live = new URL('../../web/lib/ipo-detail/blank-reason.ts', import.meta.url);
  const keys = fs.existsSync(live) ? parseSharedList(fs.readFileSync(live, 'utf8')).keys : list2184.keys;
  for (const f of FIELDS) if (f.reasonKey) assert.ok(keys.includes(f.reasonKey), `${f.key}: ${f.reasonKey}`);
  assert.throws(() => parseSharedList('export const x = 1;'), /blank reason list/);
});

test('every measured field is read as shown on at least one real or rendered page', () => {
  const pages = [atomberg, utazzo, fx('site-2184-full-main.html'), fx('site-2184-full-sme.html')].map((p) => readSitePage(p, CAPTURED));
  const neverRead = FIELDS.map((f) => f.key).filter((k) => !pages.some((r) => r[k].value));
  assert.deepEqual(neverRead, ['marketMakerName'], 'covered by the saved page text tests below');
});

test('blank blocks are not read as shown by the wider patterns', () => {
  const r = readSitePage('## Business Model\nNot confirmed yet\n## Company strengths\nNot confirmed yet\nObjects of the Issue\nIPO objectives not available\nCategory | Reservation % | Shares Offered | Max Allottees |\nRetail | 100% | N/A | N/A |\nPrice to book\nNot confirmed yet\n');
  for (const key of ['about', 'strengths', 'objects', 'reservationShares', 'maxAllottees', 'priceToBook']) assert.equal(r[key].value, false, key);
});

test('the reservation block: percentages and the "shares reserved" sentence are not share counts', () => {
  const limits = pageText('<h2>Issue reservation</h2><p>The limits stated for the offer, not the number of shares reserved for each category.</p><p>The offer document leaves the share counts for institutional and non-institutional investors blank, to be filled in after the issue price is fixed.</p>');
  const r = readSitePage(limits);
  assert.equal(r.reservationShares.value, false);
  assert.equal(r.reservationShares.proven, true);
  assert.equal(r.maxAllottees.proven, true);
  assert.equal(classify({ key: 'maxAllottees', ours: r.maxAllottees, na: null, cg: false, ipw: false }), 'valid_reason');
  assert.equal(classify({ key: 'maxAllottees', ours: r.maxAllottees, na: null, cg: true, ipw: false }), 'fail_one_site');
});

test('a worked-out maximum allottees figure with its asterisk is a value', () => {
  const t = pageText('<table><tr><th>Category</th><th>Reservation %</th><th>Shares Offered</th><th>Max Allottees</th></tr><tr><td>Individual Investors</td><td>35.10%</td><td>8,67,200</td><td><span>271*</span></td></tr></table>');
  assert.equal(readSitePage(t).maxAllottees.value, true);
  assert.equal(readSitePage(t).reservationShares.value, true);
});

test('an offer stated to have no anchor portion does not apply, unless another site shows anchor figures', () => {
  const ours = { value: false, words: 'Not applicable to this IPO' };
  const base = { key: 'anchorList', ours, na: null, apiReason: 'NOT_APPLICABLE' };
  assert.equal(classify({ ...base, cg: false, ipw: false }), 'not_applicable');
  assert.equal(classify({ ...base, cg: true, ipw: false }), 'fail_one_site');
});

// E-valuation-advert-hidden: the valuation block's price row went blank with no count noticing.
test('price per share is read from the valuation table row, never from another line', () => {
  const read = (rows) => readSitePage(pageText(`<h3>Valuation at the price band</h3><table><tbody>${rows}</tbody></table>`)).pricePerShare.value;
  assert.equal(read('<tr><td>Price per share</td><td>93</td><td>98</td></tr>'), true);
  assert.equal(read('<tr><td>Price per share</td><td>—</td><td>84</td></tr>'), true);
  assert.equal(read('<tr><td>Fresh issue shares</td><td>10,00,000</td></tr>'), false);
});

// Row E-page-score-fix: four miscounts found on the live pages of 25 Dec 2026, each on saved page text.
const saved = (f) => readSitePage(fs.readFileSync(new URL(`./fixtures/page-completeness/${f}`, import.meta.url), 'utf8'), '2026-12-26');

test('the note "not the number of shares reserved" is not a count of shares reserved', () => {
  assert.equal(saved('text-limits-note.txt').reservationShares.value, false);
  const counts = saved('text-reservation-counts.txt');
  assert.equal(counts.reservationShares.value, true);
  assert.equal(counts.maxAllottees.value, true, 'maximum allottees printed under multi-line category cells');
});

test('a market maker is read from its own line, never from the subscription row', () => {
  assert.equal(saved('text-market-maker-subscription.txt').marketMakerName.value, false);
  assert.equal(saved('text-market-maker.txt').marketMakerName.value, true);
  assert.deepEqual([...NOT_MEASURABLE], []);
});

test('promoter holding under "Promoter and Promoter Group, Pre Issue" is read', () => {
  const got = saved('text-promoter-holding.txt');
  assert.equal(got.holdingBefore.value, true);
  assert.equal(got.holdingAfter.value, true);
});

test('the full page score (Python: cells, verdicts, field list) passes its own tests', () => {
  const run = spawnSync('python3', ['-m', 'unittest', 'discover', '-s', 'scripts/tests', '-p', 'page_*_test.py'], {
    cwd: new URL('../..', import.meta.url), encoding: 'utf8',
  });
  assert.equal(run.status, 0, `${run.error?.message ?? ''}\n${run.stderr}`);
});

test('net asset value in a later year column is shown', () => {
  const page = pageText('<table><tr><th>Net asset value per share (₹)</th><td>—</td><td>—</td><td>37.31</td></tr></table>');
  assert.equal(readSitePage(page).nav.value, true);
});

test('labels the live pages print are read as shown', () => {
  const shown = (html) => readSitePage(pageText(html));
  const got = shown([
    '<p>Promoter and Promoter Group, Pre Issue</p><p>93.00%</p><p>Promoter Holding, Post Issue</p><p>60.31%</p>',
    '<table><tr><th>Net asset value per share (₹)</th><td>—</td><td>—</td><td>37.31</td></tr>',
    '<tr><th>Fresh issue shares</th><td>—</td><td>37,05,600</td></tr><tr><th>Offer for sale shares</th><td>9,02,400</td></tr>',
    '<tr><th>Total offer shares</th><td>4,62,08,526</td></tr></table>',
    '<p>Shares after the issue</p><p>about 21.73 croreExpected at the upper price</p>',
    '<p>EPS after the issue, FY2026, restated</p><p>₹9.28</p>',
  ].join(''));
  for (const key of ['holdingBefore', 'holdingAfter', 'nav', 'freshIssue', 'offerForSale', 'issueSizeShares', 'sharesAfter', 'epsBasic']) assert.equal(got[key].value, true, key);
  const none = shown('<p>Promoter Holding, Post Issue</p><p>Post-IPO data not available yet</p><table><tr><th>Offer for sale shares</th><td>0</td><td>0</td></tr></table>');
  assert.equal(none.holdingAfter.value, false);
  assert.equal(none.offerForSale.value, false);
});
