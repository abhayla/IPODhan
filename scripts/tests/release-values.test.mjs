// Values below are captures of 24 Dec 2026: public API of ipodhan.com (875bc3ee), the offer documents' own lines,
// and Chittorgarh's Integris Medtech page. Each known-wrong case was found by hand that day (recent-pages check).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { markNotRead, readFilings } from '../lib/release-documents.mjs';
import {
  lostReads,
  pageFlags,
  diffCells, filingLines, findInFiling, holdsBack, judge, pageCells, readSecondOpinion, renderReport, ruleFindings, secondOpinionText,
  summarize, withheldRows,
  SNAPSHOT_META, deployChanges, deployFails, deployProblems, inReleaseScope, liveOnTest, snapshotScope, toJudge,
} from '../lib/release-values.mjs';
import { afterLive, liveChanges, notCompared, parseStoredSources, pickSample, renderSample, sourceOf } from '../lib/release-sample.mjs';

const socialWorth = {
  ipo: { status: 'LISTED', priceRangeMax: 179, closeDate: '2026-12-16' },
  anchorInvestor: { totalSharesOffered: 23704912, totalAmountRaised: '42.43' },
};
const harit = {
  ipo: { status: 'CLOSED', priceRangeMax: 120, lotSize: 1200, closeDate: '2026-12-21' },
  subscriptions: [{ timestamp: '2026-12-21T12:35:08.574Z', totalSubscription: '4.01', qibSubscription: '0.00', niiSubscription: '0.00', retailSubscription: '0.00', totalSharesBid: 24592800, sharesOffered: 6139200 }],
};
const cloud = {
  ipo: { status: 'LISTED', closeDate: '2026-12-09' },
  subscriptions: [{ timestamp: '2026-12-08T17:00:00.000Z', totalSubscription: '2.35' }],
};
const keys = (detail) => ruleFindings(detail).flatMap((f) => f.keys);

test('an anchor amount ten times too small is wrong (Social Worth 42.43 for 424.32 crore)', () => {
  assert.deepEqual(keys(socialWorth), ['anchorInvestor.totalAmountRaised']);
  assert.equal(judge({ key: 'anchorInvestor.totalAmountRaised', value: '42.43', detail: socialWorth, rules: ruleFindings(socialWorth) }).verdict, 'wrong');
});

test('a withheld anchor amount stays listed as a repair owed, without holding the release', () => {
  const withheld = { ipo: socialWorth.ipo, anchorInvestor: { totalSharesOffered: 23704912, totalAmountRaised: null, amountWithheld: true, rowAmountsWithheld: true } };
  const verdict = judge({ key: 'anchorInvestor.amountWithheld', value: true, detail: withheld, rules: ruleFindings(withheld) });
  assert.equal(verdict.verdict, 'wrong');
  assert.equal(verdict.storedOnly, true);
});

test('categories at 0.00x under a positive total are wrong, and a correct total is not', () => {
  assert.deepEqual(keys(harit), ['subscription.qibSubscription', 'subscription.niiSubscription', 'subscription.retailSubscription']);
});

test('a "final" subscription read before the close is wrong', () => {
  assert.deepEqual(keys(cloud), ['subscription.totalSubscription']);
  const open = { ...cloud, ipo: { status: 'OPEN', closeDate: '2026-12-28' } };
  assert.deepEqual(keys(open), []);
});

// Oswal Cables RHP lines, as pdftotext prints them.
const oswal = filingLines([
  'Equity Shares outstanding prior to the Offer (as at the date 189,000,000 Equity Shares of face value of ₹ 5/- each',
  '\fsub-divided from 94,500,000 equity shares of face value of ₹10 each to 189,000,000 Equity Shares of face value of ₹ 5/- each.',
  'Net worth 13,745.00 10,200.00 8,000.00',
].join('\n'));

test('a share count printed beside its label is proven, with its page', () => {
  assert.deepEqual(findInFiling('ipoDetails.sharesPreIssue', 189000000, oswal), { page: 1, note: 'printed as 189000000 count' });
});

test('wrong values are never proven: another number, another row, a blank', () => {
  assert.equal(findInFiling('ipoDetails.sharesPreIssue', 189000001, oswal), null);
  assert.equal(findInFiling('ipoDetails.sharesPreIssue', 94500000, oswal), null);
  assert.equal(findInFiling('financialData.totalAssets', '137.45', oswal), null);
  assert.equal(findInFiling('ipoDetails.sharesPreIssue', 189000000, []), null);
});

test('a yearly figure in a labelled row needs a second reading of its year', () => {
  const input = { key: 'financialData.netWorth', value: '137.45', detail: {}, filings: [{ type: 'RHP', lines: oswal }] };
  assert.equal(judge(input).verdict, 'not_provable');
  assert.equal(judge({ ...input, cg: { figures: { '2026.netWorth': 137.45 } } }).printed, true);
  assert.equal(judge({ ...input, cg: { figures: { '2026.netWorth': 200 } } }).verdict, 'disputed');
});

test('a second opinion alone never proves a value', () => {
  assert.equal(judge({ key: 'financialData.netWorth', value: '137.45', detail: {}, cg: { figures: { '2026.netWorth': 137.45 } } }).verdict, 'not_provable');
});

test('a face value the document does not print is wrong (Paptech Rs 1 for Rs 10)', () => {
  const lines = filingLines(Array(5).fill('Equity Shares of face value of ₹ 10 each').join('\n'));
  assert.equal(judge({ key: 'ipo.faceValue', value: 1, detail: {}, filings: [{ type: 'RHP', lines }] }).verdict, 'wrong');
  assert.equal(judge({ key: 'ipo.faceValue', value: 10, detail: {}, filings: [{ type: 'RHP', lines }] }).printed, true);
});

test('promoter holding that differs from the second site is disputed (Integris 28.79 against 83.50)', () => {
  const html = `<table><thead><tr><th>Period Ended</th><th>30 Jun 2026</th><th>31 Mar 2026</th></tr></thead><tbody><tr><td>NET Worth</td><td>3,836.30</td><td>3,789.75</td></tr></tbody></table>
<table><tbody>
        <tr>
          <td>Promoter and Promoter Group</td>
          <td class="text-end">83.50%</td>
          <td class="text-end">  66.81%</td>
        </tr></tbody></table>`;
  const cg = readSecondOpinion(secondOpinionText(html));
  assert.deepEqual([cg.promoterPre, cg.promoterPost, cg.figures['2026.netWorth']], [83.5, 66.81, 3789.75]);
  assert.equal(judge({ key: 'financialData.promoterHoldingPreIssue', value: '28.79', detail: {}, cg }).verdict, 'disputed');
});

test('a proven value that goes blank holds the release back; an unproven blank does not', () => {
  const before = { ipo: { faceValue: 10 }, financialData: { eps: '1.53', debtToEquity: '1.70' }, ipoDetails: {} };
  const after = { ipo: { faceValue: 10 }, financialData: {}, ipoDetails: {} };
  assert.deepEqual(diffCells(before, after).map((c) => [c.key, c.change]), [['financialData.debtToEquity', 'blanked'], ['financialData.eps', 'blanked']]);
  const rows = [
    { key: 'financialData.eps', change: 'blanked', verdict: 'matches' },
    { key: 'financialData.debtToEquity', change: 'blanked', verdict: 'not_provable' },
    { key: 'ipo.lotSize', change: 'added', verdict: 'not_provable' },
  ];
  assert.deepEqual(holdsBack(rows).map((r) => r.key), ['financialData.eps']);
  const summary = summarize(rows);
  assert.deepEqual([summary.changedValues, summary.matches, summary.blanked, summary.correctValuesGoingBlank], [1, 0, 2, 1]);
  assert.match(renderReport({ summary, rows: rows.map((r) => ({ slug: 'oswal-cables', before: '1', after: null, ...r })), unread: [], header: '# h' }), /Correct values going blank \(1\)/);
});

test('a read-time hiding rule lists the production values the deploy will blank', () => {
  const detail = { financialData: { debtToEquity: '1.70', eps: '1.53' }, ipoDetails: { promoterSharesHeld: 28 } };
  const rules = [{ key: '^financialData\\.debtToEquity$', pr: 'OD-304', why: 'no proven year' }, { key: 'promoterSharesHeld', below: 10000, pr: 'x', why: 'y' }];
  assert.deepEqual(withheldRows(detail, rules).map((r) => [r.key, r.change]), [
    ['financialData.debtToEquity', 'blanked_at_deploy'], ['ipoDetails.promoterSharesHeld', 'blanked_at_deploy'],
  ]);
});

// Krishna Buildspace style listing row: the four listing-day figures each have their own exchange column.
test('a listing-day figure is judged against its own column of the exchange file', () => {
  const exchange = { listingDay: [{ exchange: 'BSE', open: 79, high: 82.95, low: 75.05, close: 80 }] };
  const verdict = (key, value) => judge({ key: `listingPerformance.${key}`, value, detail: {}, exchange }).verdict;
  assert.equal(verdict('listingOpenPrice', '79.00'), 'matches');
  assert.equal(verdict('listingHighPrice', '82.95'), 'matches');
  assert.equal(verdict('listingClosePrice', '79.00'), 'wrong');
});

test('a slot with an older or no subscription reading is not compared on subscription', () => {
  const before = { subscriptions: [{ timestamp: '2026-12-11T19:30:12.940Z', totalSubscription: '4.41' }] };
  assert.deepEqual(diffCells(before, { subscriptions: [] }), []);
  assert.deepEqual(diffCells(before, { subscriptions: [{ timestamp: '2026-12-07T13:45:05.000Z', totalSubscription: '0.22' }] }), []);
  const newer = { subscriptions: [{ timestamp: '2026-12-11T20:00:00.000Z', totalSubscription: '4.50' }] };
  assert.ok(diffCells(before, newer).some((c) => c.key === 'subscription.totalSubscription'));
});

// Oswal Cables' page table as staging served it on 24 Dec, and the RHP's EPS line (newest year first).
const oswalPage = `<table><thead><tr><th>Metric</th><th>FY2024</th><th>FY2025</th><th>FY2026</th><th>6M Sep 2026</th></tr></thead><tbody>
<tr><td>Basic EPS (₹)</td><td>1.41</td><td>1.58</td><td>1.53</td><td>Not available</td></tr>
<tr><td>Net worth (₹ Cr)</td><td>78.95</td><td>108.58</td><td>Not available</td><td>181.77</td></tr></tbody></table>`;

test('a statement table that disappears from the page is a lost correct value', () => {
  const before = { page: pageCells(oswalPage) };
  const lost = diffCells(before, { page: {} });
  assert.ok(lost.every((c) => c.change === 'blanked'));
  assert.ok(lost.some((c) => c.key === 'page.statement.Basic EPS.FY2026'));
  const filings = [{ type: 'RHP', lines: filingLines('Earnings per share FY2026 FY2025 FY2024\n(1) Basic 1.53 1.58 1.41') }];
  const eps = judge({ key: 'page.statement.Basic EPS.FY2026', value: '1.53', detail: before, filings });
  assert.equal(eps.printed, true);
  assert.deepEqual(holdsBack([{ change: 'blanked', ...eps }]).length, 1);
});

test('a statement figure printed out of its year order, or alone, is not proven', () => {
  const detail = { page: pageCells(oswalPage) };
  const judged = (text) => judge({ key: 'page.statement.Basic EPS.FY2026', value: '1.53', detail, filings: [{ type: 'RHP', lines: filingLines(text) }] }).printed ? 'printed' : 'not_provable';
  assert.equal(judged('(1) Basic 1.41 1.53 1.58'), 'not_provable');
  assert.equal(judged('(1) Basic 1.53'), 'not_provable');
});

test('an unread page hides no value', () => {
  assert.deepEqual(diffCells({ page: pageCells(oswalPage) }, {}), []);
});

// Dasra Healthcare RHP, in lakhs: the page shows the same figures in crore to two decimals.
test('a figure printed in lakhs matches our crore figure to its rounding, and a neighbour does not', () => {
  const detail = { page: { 'statement.Revenue from operations.FY2024': '46.12', 'statement.Revenue from operations.FY2025': '51.1', 'statement.Revenue from operations.FY2026': '62.25' } };
  const filings = [{ type: 'RHP', lines: filingLines('Particulars June 30, 2026 Fiscal 2026 Fiscal 2025 Fiscal 2024\nRevenue from Operations(1) 3,594.61 6,224.74 5,109.92 4,612.10') }];
  const judged = (value) => judge({ key: 'page.statement.Revenue from operations.FY2026', value, detail, filings }).printed ? 'printed' : 'not_provable';
  assert.equal(judged('62.25'), 'printed');
  assert.equal(findInFiling('financialData.revenueFy2026', '62.30', filings[0].lines), null);
});

test('a stored value the page hides or relabels is listed apart and holds nothing back', () => {
  const detail = {
    ipo: { status: 'OPEN' },
    subscriptions: [{ timestamp: '2026-12-24T10:00:00Z', totalSubscription: '2.10', qibSubscription: '0', niiSubscription: '0', retailSubscription: '0' }],
    pageFlags: pageFlags('<p>Reservation % 1.00%</p><script>"0.00x"</script><p>Total 2.10x, 10.00x</p>'),
  };
  const [rule] = ruleFindings(detail);
  const verdict = judge({ key: rule.keys[0], value: '0', detail, rules: [rule] });
  assert.equal(verdict.storedOnly, true);
  const rows = [{ key: rule.keys[0], change: 'changed', ...verdict }];
  assert.deepEqual(holdsBack(rows), []);
  assert.equal(summarize(rows).wrong, 0);
  assert.equal(summarize(rows).wrongStoredNotShown, 1);
  const shown = ruleFindings({ ...detail, pageFlags: pageFlags('<td>0.00x</td>') })[0];
  assert.equal(shown.storedOnly, undefined);
});

test('a statement row whose years the document header contradicts is not proven', () => {
  const filings = [{ type: 'RHP', lines: filingLines('Earnings per share FY2026 FY2025 FY2024 FY2023\n(1) Basic 1.53 1.58 1.41 1.20') }];
  const page = (a, b, c) => ({ page: { 'statement.Basic EPS.FY2024': a, 'statement.Basic EPS.FY2025': b, 'statement.Basic EPS.FY2026': c } });
  const judged = (detail, value) => judge({ key: 'page.statement.Basic EPS.FY2026', value, detail, filings }).printed ? 'printed' : 'not_provable';
  assert.equal(judged(page('1.41', '1.58', '1.53'), '1.53'), 'printed');
  assert.equal(judged(page('1.53', '1.58', '1.41'), '1.41'), 'not_provable'); // reversed
  assert.equal(judged(page('1.20', '1.41', '1.58'), '1.58'), 'not_provable'); // one year behind
});

test('a date is not proven by the neighbouring timetable row', () => {
  const lines = filingLines('Bid/Offer closes on Thursday, December 10, 2026\nFinalisation of Basis of Allotment December 11, 2026\nBid/Offer opens on\nTuesday, December 8, 2026');
  assert.equal(findInFiling('ipo.closeDate', '2026-12-11', lines), null);
  assert.ok(findInFiling('ipo.closeDate', '2026-12-10', lines));
  assert.ok(findInFiling('ipo.openDate', '2026-12-08', lines));
});

test('a holding or share count the line cannot place before or after the issue is not proven', () => {
  const filings = [{ type: 'RHP', lines: filingLines('Promoter holding 83.50 28.79\nEquity Shares prior to the Issue 1,00,000 and after the Issue 1,50,000') }];
  const detail = { ipo: {} };
  assert.equal(judge({ key: 'financialData.promoterHoldingPostIssue', value: '83.50', detail, filings }).verdict, 'not_provable');
  assert.equal(judge({ key: 'ipoDetails.sharesPostIssue', value: 100000, detail, filings }).verdict, 'not_provable');
});

test('a blanked current ratio is seen, and an IPO or page lost on the after side is named', () => {
  assert.equal(diffCells({ financialData: { currentRatio: '1.20' } }, { financialData: {} })[0].key, 'financialData.currentRatio');
  assert.deepEqual(lostReads({ a: {}, b: { page: {} }, c: {} }, { b: {}, c: {} }), ['a (API)', 'b (page)']);
});

test('a date is bound to the one event named just before it, in wrapped and one-line timetables', () => {
  const wrapped = filingLines('Bid/Offer opens on\nDecember 8, 2026\nBid/Offer closes on\nDecember 10, 2026\nFinalisation of Basis of Allotment\nDecember 11, 2026\nInitiation of refunds\nDecember 14, 2026');
  assert.ok(findInFiling('ipo.closeDate', '2026-12-10', wrapped));
  assert.ok(findInFiling('ipo.allotmentDate', '2026-12-11', wrapped));
  assert.equal(findInFiling('ipo.closeDate', '2026-12-08', wrapped), null);
  assert.equal(findInFiling('ipo.allotmentDate', '2026-12-10', wrapped), null);
  assert.equal(findInFiling('ipoDetails.initiationOfRefundsDate', '2026-12-11', wrapped), null);
  const oneLine = filingLines('OPENS ON: December 8, 2026 CLOSES ON: December 10, 2026');
  assert.ok(findInFiling('ipo.openDate', '2026-12-08', oneLine));
  assert.ok(findInFiling('ipo.closeDate', '2026-12-10', oneLine));
  assert.equal(findInFiling('ipo.openDate', '2026-12-10', oneLine), null);
  assert.equal(findInFiling('ipo.closeDate', '2026-12-08', oneLine), null);
});

test('the year order comes from the nearest header only, in every form it is printed', () => {
  const page = (a, b, c) => ({ page: { 'statement.Basic EPS.FY2024': a, 'statement.Basic EPS.FY2025': b, 'statement.Basic EPS.FY2026': c } });
  const judged = (header, detail, value) => judge({ key: 'page.statement.Basic EPS.FY2026', value, detail, filings: [{ type: 'RHP', lines: filingLines(`Earnings for Fiscal 2024, Fiscal 2025 and Fiscal 2026 is given below\n${header}\nBasic 1.53 1.58 1.41`) }] }).printed ? 'printed' : 'not_provable';
  for (const header of ['Particulars Fiscal 2026 2025 2024', 'Particulars 31-Mar-26 31-Mar-25 31-Mar-24', 'Particulars FY26 FY25 FY24', 'Particulars\nMarch 31, 2026 2025 2024']) {
    assert.equal(judged(header, page('1.41', '1.58', '1.53'), '1.53'), 'printed', header);
    assert.equal(judged(header, page('1.53', '1.58', '1.41'), '1.41'), 'not_provable', header);
  }
  assert.equal(judged('Particulars', page('1.53', '1.58', '1.41'), '1.41'), 'not_provable');
});

test('text found in a document never reads as matches, and still holds a blanked value back', () => {
  const lines = filingLines('Bid/Offer closes on December 10, 2026\nEarnings per share Fiscal 2026 2025 2024\nBasic 1.53 1.58 1.41\nWebsite www.example.co.in');
  const detail = { ipo: {}, page: { 'statement.Basic EPS.FY2024': '1.41', 'statement.Basic EPS.FY2025': '1.58', 'statement.Basic EPS.FY2026': '1.53' } };
  for (const [key, value] of [['ipo.closeDate', '2026-12-10'], ['page.statement.Basic EPS.FY2026', '1.53'], ['ipo.companyWebsite', 'https://www.example.co.in']]) {
    const verdict = judge({ key, value, detail, filings: [{ type: 'RHP', lines }] });
    assert.equal(verdict.verdict, 'not_provable', key);
    assert.match(verdict.note, /printed on RHP page 1 .*check by hand/, key);
    assert.equal(holdsBack([{ key, change: 'blanked', ...verdict }]).length, 1, key);
  }
});

// ---- Row E-checker-documents-not-downloaded: Gujarat Victory, night of 30 Dec 2026 (run 52644644014):
// the RHP on listing.bseindia.com timed out and SEBI cut the Prospectus, so the IPO had no document text.
const PDF = Buffer.from(`%PDF-1.4 ${'x'.repeat(100)}`);
const sha = (b) => createHash('sha256').update(b).digest('hex');
const gujarat = { documents: [
  { type: 'RHP', isActive: true, url: 'https://listing.bseindia.com/Download//PreAnchor/GujaratVictoryRHP_20261202163608.zip', sha256: sha(PDF) },
] };
const toText = async () => 'Price Band '.repeat(400);
const dirs = () => ({ cacheDir: mkdtempSync(join(tmpdir(), 'docs-')), copiesDir: mkdtempSync(join(tmpdir(), 'copies-')) });
const timeout = async () => ({ why: 'UND_ERR_CONNECT_TIMEOUT' });

test('a source that cannot be reached is read from the stored copy, and the record says so', async () => {
  const { cacheDir, copiesDir } = dirs();
  writeFileSync(join(copiesDir, `${sha(PDF)}.pdf`), PDF);
  const got = await readFilings('gujarat', gujarat, { cacheDir, copiesDir, fetchDoc: timeout, toText });
  assert.equal(got.filings.length, 1);
  assert.deepEqual(got.unread, []);
  assert.match(got.fromCopy[0].note, /source not reached \(UND_ERR_CONNECT_TIMEOUT\).*change at the source was not checked/);
});

test('no stored copy, or a copy with another fingerprint: the document is named as not read and never cached', async () => {
  const { cacheDir, copiesDir } = dirs();
  writeFileSync(join(copiesDir, `${sha(PDF)}.pdf`), Buffer.from('%PDF-1.4 other'));
  const got = await readFilings('gujarat', gujarat, { cacheDir, copiesDir, fetchDoc: timeout, toText });
  assert.equal(got.filings.length, 0);
  assert.deepEqual(got.unread.map((u) => [u.type, u.why, u.sha256]), [['RHP', 'UND_ERR_CONNECT_TIMEOUT', sha(PDF)]]);
  assert.deepEqual(readdirSync(cacheDir), []);
});

test('the source is read first; a changed document is read fresh and named', async () => {
  const { cacheDir, copiesDir } = dirs();
  writeFileSync(join(copiesDir, `${sha(PDF)}.pdf`), PDF);
  const changed = Buffer.from('%PDF-1.4 new edition');
  const got = await readFilings('gujarat', gujarat, { cacheDir, copiesDir, fetchDoc: async () => ({ body: changed }), toText });
  assert.equal(got.fromCopy.length, 0);
  assert.match(got.changed[0].note, /changed at the source/);
});

test('an error page served in place of the document is not read, and is not cached as an empty document', async () => {
  const { cacheDir, copiesDir } = dirs();
  const got = await readFilings('gujarat', gujarat, { cacheDir, copiesDir, fetchDoc: async () => ({ body: Buffer.from('<html>Access Denied</html>') }), toText });
  assert.deepEqual(got.unread.map((u) => u.why), ['not a PDF or zip']);
  assert.deepEqual(readdirSync(cacheDir), []);
});

test('an unproven value of an IPO with an unread document says document not read', () => {
  const rows = [{ slug: 'gujarat', key: 'ipo.lotSize', verdict: 'not_provable', note: 'not found in the offer document' },
    { slug: 'gujarat', key: 'ipo.faceValue', verdict: 'matches', note: 'printed' }, { slug: 'other', key: 'ipo.lotSize', verdict: 'not_provable', note: 'n' }];
  markNotRead(rows, { gujarat: [{ type: 'RHP', why: 'UND_ERR_CONNECT_TIMEOUT' }] });
  assert.deepEqual(rows.map((r) => r.note), ['document not read: RHP (UND_ERR_CONNECT_TIMEOUT)', 'printed', 'n']);
});

test('the audit script names a document its source does not serve (--probe, against a local server)', async () => {
  const server = createServer((req, res) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    if (req.url.startsWith('/api/ipos?')) return res.end(JSON.stringify({ data: [{ slug: 'gujarat', status: 'OPEN' }] }));
    if (req.url === '/api/ipos/gujarat') return res.end(JSON.stringify({ documents: [{ type: 'RHP', isActive: true, url: `${base}/rhp.pdf`, sha256: sha(PDF) }] }));
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'probe-'));
  const out = join(dir, 'unread.json');
  try {
    // TMPDIR keeps the script's text cache inside this test's folder.
    await promisify(execFile)(process.execPath, ['scripts/audit-release-values.mjs', '--prod', `http://127.0.0.1:${server.address().port}`, '--probe', out], { env: { PATH: process.env.PATH, TMPDIR: dir }, timeout: 60_000 });
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')).gujarat.map((u) => [u.type, u.why, u.sha256]), [['RHP', 'HTTP 404', sha(PDF)]]);
  } finally {
    server.close();
  }
});

// Opus review B1: for a zip the document's fingerprint is the PDF member's, not the zip's (NSE RHP and price band zips).
const ZIP = Buffer.from('UEsDBBQAAAAAAAAAIVwwYbU0EQAAABEAAAAFAAAAYS5wZGYlUERGLTEuNCBtZW1iZXIgMVBLAwQUAAAAAAAAACFcijC8rREAAAARAAAABQAAAGIucGRmJVBERi0xLjQgbWVtYmVyIDJQSwECFAMUAAAAAAAAACFcMGG1NBEAAAARAAAABQAAAAAAAAAAAAAAgAEAAAAAYS5wZGZQSwECFAMUAAAAAAAAACFcijC8rREAAAARAAAABQAAAAAAAAAAAAAAgAE0AAAAYi5wZGZQSwUGAAAAAAIAAgBmAAAAaAAAAAAA', 'base64');
const zipDoc = (hash) => ({ documents: [{ type: 'RHP', isActive: true, url: 'https://nsearchives.nseindia.com/content/ipo/RHP_X.zip', sha256: hash }] });
const fetchZip = async () => ({ body: ZIP });

test('a zip whose member has the stored fingerprint is not a changed document', async () => {
  const got = await readFilings('x', zipDoc(sha(Buffer.from('%PDF-1.4 member 2'))), { ...dirs(), fetchDoc: fetchZip, toText });
  assert.deepEqual([got.changed, got.unread], [[], []]);
});

test('a zip with no member of that fingerprint is named as changed; so is one that cannot be opened', async () => {
  const got = await readFilings('x', zipDoc(sha(PDF)), { ...dirs(), fetchDoc: fetchZip, toText });
  assert.match(got.changed[0].note, /changed at the source/);
  assert.deepEqual(got.unread, []);
});

test('a stored copy standing in for a zip says only that file was read', async () => {
  const { cacheDir, copiesDir } = dirs();
  writeFileSync(join(copiesDir, `${sha(PDF)}.pdf`), PDF);
  const got = await readFilings('x', zipDoc(sha(PDF)), { cacheDir, copiesDir, fetchDoc: timeout, toText });
  assert.match(got.fromCopy[0].note, /only that file of the zip was read/);
});

// ---- Row W14-11 (requirement 14.9): the test site before the deploy against after its data run.

const LIVE = '02a4d72bedc';
const CAND = '8606789122e';
const NOW = Date.parse('2027-01-01T06:00:00Z');
const TEST = 'https://staging.ipodhan.com';
const detail = (over = {}) => ({
  ipo: { status: 'OPEN', priceRangeMax: 120, lotSize: 1200, closeDate: '2027-01-04', ...over.ipo },
  ipoDetails: { minInvestment: 144000, ...over.ipoDetails },
  financialData: { peRatio: '16.40', ...over.financialData },
  ...(over.subscriptions && { subscriptions: over.subscriptions }),
  page: over.page ?? {},
});
// One of each board: mainboard, NSE SME, BSE SME.
const boards = ['integris-medtech-ltd', 'yogiraj-powertech-ltd', 'shree-balajee-tapes-ltd'];
const shot = (version, takenAt, details = {}) => ({
  [SNAPSHOT_META]: { base: TEST, version, takenAt },
  ...Object.fromEntries(boards.map((s) => [s, details[s] ?? detail()])),
});
const good = () => ({ before: shot(LIVE, '2027-01-01T04:00:00Z'), after: shot(CAND, '2027-01-01T05:30:00Z'), candidate: `${CAND}0000`, live: LIVE, testBase: TEST, required: boards, now: NOW });
const judged = (before, after) => deployChanges(before, after).map((c) => {
  const blank = c.change === 'blanked';
  const d = blank ? before : after;
  return { ...c, ...judge({ key: c.key, value: blank ? c.before : c.after, detail: d, rules: ruleFindings(d) }) };
});
const failKeys = (before, after) => judged(before, after).filter(deployFails).map((r) => r.key);

test('a value the deploy blanks fails, on mainboard, NSE SME and BSE SME', () => {
  for (const slug of boards) {
    const after = detail({ financialData: { peRatio: null } });
    assert.deepEqual(failKeys(detail(), after), ['financialData.peRatio'], slug);
  }
});

test('a planted wrong value the data run writes fails', () => {
  const after = detail({ ipoDetails: { minInvestment: 100 } });
  assert.deepEqual(failKeys(detail(), after), ['ipoDetails.minInvestment']);
});

test('an unchanged cell the release turns wrong through another cell fails', () => {
  const after = detail({ ipo: { lotSize: 1000 } });
  assert.deepEqual(failKeys(detail(), after), ['ipoDetails.minInvestment']);
});

test('a difference that was there before the deploy does not fail and is not to judge', () => {
  const old = detail({ ipoDetails: { minInvestment: 100 } });
  assert.deepEqual(judged(old, old), []);
});

test('a value changed from wrong to right passes, and a wrong value blanked passes', () => {
  const wrong = detail({ ipoDetails: { minInvestment: 100 } });
  assert.deepEqual(failKeys(wrong, detail()), []);
  assert.deepEqual(failKeys(wrong, detail({ ipoDetails: { minInvestment: null } })), []);
});

test('a changed value with no proven source is listed to judge, not passed silently', () => {
  const rows = judged(detail(), detail({ financialData: { peRatio: '18.10' } }));
  assert.equal(rows.filter(deployFails).length, 0);
  assert.deepEqual(toJudge(rows).map((r) => r.key), ['financialData.peRatio']);
});

test('subscription lost on the same test site is a loss, not a stale reading', () => {
  const before = detail({ subscriptions: [{ timestamp: '2026-12-31T10:00:00Z', totalSubscription: '4.01' }] });
  assert.deepEqual(failKeys(before, detail()), ['subscription.totalSubscription']);
});

test('a complete pair of snapshots has no problem', () => {
  assert.deepEqual(deployProblems(good()), []);
});

test('a missing, stale, foreign or incomplete snapshot is never a pass, each with its reason', () => {
  const why = (change) => deployProblems({ ...good(), ...change }).join(' | ');
  assert.match(why({ before: null }), /no snapshot of the test site taken before the deploy/);
  assert.match(why({ before: { [boards[0]]: detail() } }), /records no version/);
  assert.match(why({ before: shot(CAND, '2027-01-01T04:00:00Z') }), /served 8606789122e, not the live version/);
  assert.match(why({ before: shot('31afcae37f5', '2027-01-01T04:00:00Z') }), /not the live version/);
  assert.match(why({ before: shot(LIVE, '2026-12-30T04:00:00Z') }), /older than 24 h/);
  assert.match(why({ after: shot(LIVE, '2027-01-01T05:30:00Z') }), /not the version under release/);
  assert.match(why({ before: shot(LIVE, '2027-01-01T05:45:00Z') }), /not taken after/);
  assert.match(why({ testBase: 'https://ipodhan.com' }), /not from https:\/\/ipodhan\.com/);
  assert.match(why({ required: [...boards, 'new-ipo'] }), /new-ipo: missing from the snapshot before/);
  assert.match(why({ required: [] }), /no open, upcoming/);
  const noPage = good();
  delete noPage.after[boards[2]].page;
  assert.match(deployProblems(noPage).join(), /shree-balajee-tapes-ltd: missing from the reading after \(page\)/);
});

test('the IPOs the gate needs are open, upcoming and closed within 7 days, whatever their status now', () => {
  const rows = [
    { slug: 'o', status: 'OPEN' }, { slug: 'u', status: 'UPCOMING' },
    { slug: 'c7', status: 'CLOSED', closeDate: '2026-12-25' }, { slug: 'l', status: 'LISTED', closeDate: '2026-12-28' },
    { slug: 'old', status: 'LISTED', closeDate: '2026-12-15' },
  ];
  assert.deepEqual(rows.filter((r) => inReleaseScope(r, '2027-01-01')).map((r) => r.slug), ['o', 'u', 'c7', 'l']);
});

test('the script refuses a missing before snapshot with a plain reason and a non-zero exit', async () => {
  const server = createServer((req, res) => {
    const body = req.url.startsWith('/api/version') ? { data: { sha: LIVE } } : req.url.startsWith('/api/ipos?') ? { data: [] } : null;
    res.statusCode = body ? 200 : 404;
    res.end(JSON.stringify(body));
  });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = mkdtempSync(join(tmpdir(), 'deploy-'));
  try {
    const run = promisify(execFile)(process.execPath, ['scripts/audit-release-values.mjs', '--prod', base, '--staging', base,
      '--test-before', join(dir, 'none.json'), '--candidate', CAND, '--out', join(dir, 'out'), '--gate']);
    await assert.rejects(run, (e) => e.code === 2 && /no snapshot of the test site taken before the deploy/.test(e.stderr));
  } finally {
    server.close();
  }
});

test('an IPO that was in scope before the deploy stays required, so one the data run removes is never a pass', () => {
  const before = shot(LIVE, '2027-01-01T04:00:00Z');
  before['old-ipo'] = { ipo: { status: 'LISTED', closeDate: '2026-12-09' } };
  assert.deepEqual(snapshotScope(before), boards);
  assert.deepEqual(snapshotScope(null), []);
});

// ---- review 20270101-R-W14-11-1: four blockers
test('B1: a document link, a valuation figure or the company name lost on the test site fails', () => {
  const full = {
    ...detail(), ipo: { ...detail().ipo, companyName: 'Oswal Cables' },
    documents: [{ type: 'DRHP', sequenceNumber: 1, isActive: true, url: 'https://www.sebi.gov.in/a.PDF', sha256: 'ab', extractedAt: '2026-12-26' }],
    valuationFigures: [{ fiscalYear: 2025, basis: 'RESTATED', periodEnd: '2025-03-31', pat: '297.72', nav: '5.74' }],
  };
  const emptied = { ...full, ipo: { ...full.ipo, companyName: 'Oswal' }, documents: [], valuationFigures: [] };
  assert.deepEqual(failKeys(full, emptied).sort(), ['document[DRHP].urls', 'valuation[2025 RESTATED 2025-03-31].nav', 'valuation[2025 RESTATED 2025-03-31].pat']);
  assert.ok(judged(full, emptied).some((r) => r.key === 'ipo.companyName'));
  assert.deepEqual(judged(full, { ...full, documents: [{ ...full.documents[0], extractedAt: '2027-01-01' }] }), []);
});

test('B2: a correct cell blanked beside another wrong one fails, and a blank that passes is listed', () => {
  const before = detail({ ipo: { issueSize: 10 }, ipoDetails: { freshIssue: 500, ofsIssue: 300 } });
  const after = detail({ ipo: { issueSize: 10 }, ipoDetails: { freshIssue: null, ofsIssue: null } });
  assert.deepEqual(failKeys(before, after), ['ipoDetails.freshIssue', 'ipoDetails.ofsIssue']);
  const wrong = detail({ ipoDetails: { minInvestment: 100 } });
  const rows = judged(wrong, detail({ ipoDetails: { minInvestment: null } }));
  assert.equal(rows.filter(deployFails).length, 0);
  assert.deepEqual(toJudge(rows).map((r) => r.key), ['ipoDetails.minInvestment']);
});

test('B4: a cell that already broke its rule before the deploy and only moved is to judge, not a fail', () => {
  const rows = judged(detail({ ipoDetails: { minInvestment: 100 } }), detail({ ipoDetails: { minInvestment: 200 } }));
  assert.equal(rows.filter(deployFails).length, 0);
  assert.deepEqual(toJudge(rows).map((r) => r.key), ['ipoDetails.minInvestment']);
});

test('B3: an IPO the live site names by another slug is required under the test site slug', () => {
  const live = [
    { slug: 'anjali-labtech', isin: 'INE000A01011', companyName: 'Anjali Labtech Ltd' },
    { slug: 'no-isin', companyName: 'Priyanka Foods Limited' },
    { slug: 'same', companyName: 'Same' },
    { slug: 'live-only', companyName: 'Live Only Ltd' },
  ];
  const testRows = [
    { slug: 'anjali-labtech-ltd', isin: 'INE000A01011', companyName: 'Anjali Labtech' },
    { slug: 'priyanka-foods-ltd', companyName: 'Priyanka Foods Ltd.' },
    { slug: 'same', companyName: 'Same' },
  ];
  assert.deepEqual(liveOnTest(live, testRows), ['anjali-labtech-ltd', 'priyanka-foods-ltd', 'same', 'live-only']);
});

test('B3: a withdrawn IPO that closed this week is saved by --snapshot, so it can be required', async () => {
  const row = { slug: 'w-ltd', status: 'WITHDRAWN', closeDate: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10) };
  const server = createServer((req, res) => {
    const u = req.url.split('?')[0];
    const body = u === '/api/version' ? { data: { sha: LIVE } } : u === '/api/ipos' ? { data: [row] } : u === '/api/ipos/w-ltd' ? { ipo: row } : u === '/ipos/w-ltd' ? '<html></html>' : null;
    res.statusCode = body ? 200 : 404;
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise((r) => server.listen(0, r));
  const file = join(mkdtempSync(join(tmpdir(), 'snap-')), 'b.json');
  try {
    await promisify(execFile)(process.execPath, ['scripts/audit-release-values.mjs', '--snapshot', file, '--prod', `http://127.0.0.1:${server.address().port}`]);
    assert.ok(JSON.parse(readFileSync(file, 'utf8'))['w-ltd']);
  } finally {
    server.close();
  }
});

test('B1 again: two links of one document type are both watched, one lost or replaced is listed, the last lost fails', () => {
  const ad = (url) => ({ type: 'PRICE_BAND_AD', sequenceNumber: 1, isActive: true, url });
  const two = { ...detail(), documents: [ad('https://a/1.pdf'), ad('https://a/2.pdf')] };
  const listedKeys = (after) => judged(two, after).map((r) => r.key);
  assert.deepEqual(listedKeys({ ...two, documents: [ad('https://a/2.pdf')] }), ['document[PRICE_BAND_AD].urls']);
  assert.deepEqual(listedKeys({ ...two, documents: [ad('https://a/wrong.pdf'), ad('https://a/2.pdf')] }), ['document[PRICE_BAND_AD].urls']);
  assert.deepEqual(listedKeys({ ...two, documents: [ad('https://a/2.pdf'), ad('https://a/1.pdf')] }), []);
  assert.deepEqual(failKeys(two, { ...two, documents: [] }), ['document[PRICE_BAND_AD].urls']);
});

// ---------------------------------------------------------------- five sample values after a release (14.12)

const ipoPage = (segment, listingExchanges, lotSize, extra = {}) => ({
  ipo: { segment, listingExchanges, lotSize, faceValue: 10, status: 'OPEN', ...extra }, financialData: {},
});
const live = {
  before: { main: ipoPage('MAINBOARD', ['NSE', 'BSE'], 100), nsme: ipoPage('SME', ['NSE'], 1000), bsme: ipoPage('SME', ['BSE'], 1200) },
  after: {
    main: ipoPage('MAINBOARD', ['NSE', 'BSE'], 110, { registrar: 'KFin' }),
    nsme: ipoPage('SME', ['NSE'], 1600, { registrar: 'Bigshare' }),
    bsme: ipoPage('SME', ['BSE'], 2000, { registrar: 'Maashitla' }),
  },
};
const shown = Object.entries(live.after).flatMap(([slug, d]) => ['lotSize', 'registrar'].map((f) => ({ slug, key: `ipo.${f}`, after: d.ipo[f] })));
const stored = (source, receipts = []) => ({ sources: { 'ipos.lotSize': source, 'ipos.registrar': source }, receipts });
const byExchange = { main: stored({ source: 'NSE' }), nsme: stored({ source: 'NSE' }), bsme: stored({ source: 'BSE' }) };

test('after a live deploy five changed values are written with old, new, source and page link, spread over types and fields', () => {
  const changes = liveChanges(live.before, live.after, shown);
  assert.equal(changes.length, 6);
  const sample = pickSample(changes, byExchange);
  assert.deepEqual(sample.picked.map((p) => `${p.type} ${p.slug} ${p.key}`), [
    'mainboard main ipo.lotSize', 'NSE SME nsme ipo.registrar', 'BSE SME bsme ipo.lotSize', 'mainboard main ipo.registrar', 'NSE SME nsme ipo.lotSize',
  ]);
  // The same input in another order gives the same five: a rule, not chance.
  assert.deepEqual(pickSample([...changes].reverse(), byExchange).picked, sample.picked);
  const text = renderSample(sample);
  assert.match(text, /\| mainboard \| main \| ipo\.lotSize \| 100 \| 110 \| exchange NSE \| https:\/\/ipodhan\.com\/ipos\/main \|/);
  assert.match(text, /\(blank\) \| Bigshare/);
});

test('a document value names the document and page from the stored receipt of that same document and value', () => {
  const prov = {
    sources: { 'ipos.lotSize': { source: 'DRHP', docType: 'RHP', sha: 'aae13041ffff' } },
    receipts: [
      { table_name: 'ipos', field_name: 'lotSize', row_key: '', type: 'DRHP', sha: 'bbbbbbbb', value: '110', page: 3 },
      { table_name: 'ipos', field_name: 'lotSize', row_key: '', type: 'RHP', sha: 'aae13041', value: '110', page: 12 },
    ],
  };
  assert.equal(sourceOf({ key: 'ipo.lotSize', after: 110 }, prov), 'RHP page 12');
  assert.equal(sourceOf({ key: 'ipo.lotSize', after: 999 }, prov), null, 'a receipt of another value proves no page');
});

test('a value without a stored document page or exchange is listed as source not recorded, never sampled', () => {
  const noPage = { sources: { 'ipos.lotSize': { source: 'DRHP', sha: 'aae13041' } }, receipts: [{ table_name: 'ipos', field_name: 'lotSize', row_key: '', type: 'RHP', sha: 'aae13041', value: '110', page: null }] };
  const sample = pickSample(liveChanges(live.before, live.after, shown), { main: noPage, nsme: stored({ source: 'CHITTORGARH' }), bsme: stored({ source: 'BSE' }) });
  assert.deepEqual(sample.picked.map((p) => p.slug), ['bsme', 'bsme']);
  assert.equal(sample.unrecorded.length, 4);
  const text = renderSample(sample);
  assert.match(text, /Only 2 changed values have a recorded source \(6 changed\)/);
  assert.match(text, /## Source not recorded \(4\)/);
  assert.match(text, /main ipo\.lotSize: 100 -> 110/);
});

test('no changed value says so and invents nothing; fewer than five says how many', () => {
  const same = liveChanges(live.before, live.before, shown);
  assert.match(renderSample(pickSample(same, byExchange)), /no value changed/);
  assert.doesNotMatch(renderSample(pickSample(same, byExchange)), /ipodhan\.com\/ipos/);
  const two = liveChanges(live.before, live.after, shown.filter((s) => s.slug === 'main'));
  assert.match(renderSample(pickSample(two, byExchange)), /Only 2 values changed/);
});

test('only what the test site showed under this version counts; ordinary live movement is not a release change', () => {
  assert.deepEqual(liveChanges(live.before, live.after, [{ slug: 'main', key: 'ipo.lotSize', after: 999 }]), []);
  assert.deepEqual(liveChanges(live.before, live.after, [{ slug: 'main', key: 'ipo.lotSize', after: '110' }]).map((c) => [c.slug, c.before, c.after]), [['main', 100, 110]]);
});

test('the stored sources are read from the provenance job log', () => {
  const log = [
    '2026-12-31T06:04:25.4Z ===== main =====',
    '2026-12-31T06:04:26.1Z   receipt {"type":"RHP","sha":"aae13041","table_name":"ipos","field_name":"lotSize","row_key":"","value":"110","page":12}',
    '2026-12-31T06:04:26.5Z   ipos.lotSize source=DRHP conf=100 at=x prev=null prev_source=null verdict=OK by=FILING_PERSISTER ocr=null lineage={"docType": "RHP", "sourceSha": "aae13041ffff"} witnesses=null',
    '2026-12-31T06:04:26.6Z   ipos.registrar source=BSE conf=100 at=x prev=null prev_source=null verdict=OK by=SYSTEM ocr=null lineage=null witnesses=null',
  ].join('\n');
  const got = parseStoredSources(log);
  assert.equal(sourceOf({ key: 'ipo.lotSize', after: 110 }, got.main), 'RHP page 12');
  assert.equal(sourceOf({ key: 'ipo.registrar', after: 'x' }, got.main), 'exchange BSE');
});

function releaseDir() {
  const dir = mkdtempSync(join(tmpdir(), 'after-live-'));
  mkdirSync(join(dir, 'values'));
  writeFileSync(join(dir, 'checks.json'), JSON.stringify({ candidate: 'c'.repeat(40), prodSha: 'a'.repeat(40) }));
  writeFileSync(join(dir, 'values/prod.json'), JSON.stringify(live.before));
  writeFileSync(join(dir, 'values/release-values.json'), JSON.stringify({ rows: [], deploy: { rows: shown } }));
  return dir;
}
const deps = (conclusion, over = {}) => ({
  served: async () => 'cccccccccccc',
  pageCheck: async () => ({ conclusion, url: 'https://github.com/run/1' }),
  dataRun: async () => ({ deployedAt: '2027-01-01T04:00:00Z', finished: '2027-01-01 10:00:05' }),
  snapshot: async () => live.after,
  readSources: async (slugs) => Object.fromEntries(slugs.map((s) => [s, byExchange[s]])),
  ...over,
});

test('a failing page check after the deploy says go back, with the way-back version, and still writes the values', async () => {
  const dir = releaseDir();
  const got = await afterLive(dir, deps('failure'));
  assert.equal(got.exit, 1);
  assert.match(got.text, /GO BACK to a{12}/);
  assert.match(got.text, /exchange BSE/);
  assert.equal(readFileSync(join(dir, 'after-live.md'), 'utf8'), got.text);
});

test('a passed page check says nothing about going back; one that did not run is not a pass', async () => {
  const pass = await afterLive(releaseDir(), deps('success'));
  assert.equal(pass.exit, 0);
  assert.doesNotMatch(pass.text, /GO BACK/);
  const none = await afterLive(releaseDir(), deps(null));
  assert.equal(none.exit, 2);
  assert.match(none.text, /Page check NOT RUN/);
  assert.doesNotMatch(none.text, /GO BACK/);
});

test('after-live refuses while the live site serves another version, and a sample that cannot be built does not hide the page verdict', async () => {
  await assert.rejects(afterLive(releaseDir(), deps('success', { served: async () => 'aaaaaaa' })), /not live/);
  const got = await afterLive(releaseDir(), deps('failure', { readSources: async () => { throw new Error('queue busy'); } }));
  assert.equal(got.exit, 1);
  assert.match(got.text, /GO BACK/);
  assert.match(got.text, /five values NOT WRITTEN: queue busy/);
});

test('the release script judges the pages by the browser step only, and reads stored sources 8 IPOs at a time', async () => {
  const { afterLiveDeps } = await import('../ci/release-brief.mjs');
  const asked = [];
  const deps = afterLiveDeps('unused', { free: async () => {}, start: async (...a) => { asked.push(a); throw new Error('stop'); } });
  await assert.rejects(deps.readSources(Array.from({ length: 9 }, (_, i) => `ipo-${i}`)), /stop/);
  assert.equal(asked[0][0], 'provenance-readings.yml');
  assert.deepEqual([asked[0][2].slot, asked[0][2].slugs.split(',').length, asked[0][2].tables], ['prod', 8, 'all']);
});

test('a value gone blank on live is listed to look at now, fails the step, and is never "no value changed"', async () => {
  const gone = { ...live.before, main: { ...live.before.main, ipo: { ...live.before.main.ipo, lotSize: null } } };
  // The test site never showed this blank: it is listed all the same.
  const got = await afterLive(releaseDir(), deps('success', { snapshot: async () => gone }));
  assert.equal(got.exit, 3);
  assert.match(got.text, /## Went blank: look now \(1\)/);
  assert.match(got.text, /main ipo\.lotSize: 100 -> \(blank\)/);
  assert.doesNotMatch(got.text, /no value changed/);
  // A page failure still comes first.
  assert.equal((await afterLive(releaseDir(), deps('failure', { snapshot: async () => gone }))).exit, 1);
});

test('with no finished live data run since the deploy it says too early and gives no result', async () => {
  let read = false;
  const got = await afterLive(releaseDir(), deps('success', {
    dataRun: async () => ({ deployedAt: '2027-01-01T04:00:00Z', finished: null }),
    snapshot: async () => { read = true; return live.before; },
  }));
  assert.equal(got.exit, 2);
  assert.match(got.text, /TOO EARLY: run again after a live data run that started after 2027-01-01 09:30 IST has finished/);
  assert.doesNotMatch(got.text, /no value changed|Values this release changed/);
  assert.equal(read, false);
});

test('an IPO not read on live is named and stops "no value changed"', async () => {
  const short = { ...live.before, nsme: null };
  assert.deepEqual(notCompared(live.before, short), ['nsme']);
  const got = await afterLive(releaseDir(), deps('success', { snapshot: async () => short }));
  assert.equal(got.exit, 2);
  assert.match(got.text, /Not compared, not read on live: nsme/);
  assert.doesNotMatch(got.text, /no value changed/);
});

// Lines of production reading run 52937960873 (31 Dec 2026): a wake between the slots, and a slot that read.
const BETWEEN_SLOTS = [
  '2026-12-31T08:00:00.1Z RUN 2026-12-31 10:30:12 job:data ok 101923 ',
  '2026-12-31T08:00:00.2Z RUN 2026-12-31 10:31:52 primarySourceDiscovery skipped 387 data job not due: slot 08:00 IST already finished; re-read drain: nothing_pending',
];
const SLOT_RUN = [
  '2026-12-31T08:00:00.3Z RUN 2026-12-30 00:00:10 job:data ok 960000 ',
  '2026-12-31T08:00:00.4Z RUN 2026-12-30 00:15:54 primarySourceDiscovery ok 576860 ipos=12 skipped=1 found=2 not_yet=16 blocked=16 calls=68',
];

test('a live data run counts only when that wake did the slot work, not a wake between the slots or a re-read', async () => {
  const { firstDataRunAfter } = await import('../lib/release-sample.mjs');
  // Deployed 31 Dec 10:22:44 IST.
  assert.equal(firstDataRunAfter(BETWEEN_SLOTS.join('\n'), '2026-12-31T04:52:44Z'), null);
  const drain = ['RUN 2026-12-30 01:00:00 job:data ok 800000 ', 'RUN 2026-12-30 01:13:22 primarySourceDiscovery ok 698060 re-read drain: ipos=2 reads=4'];
  assert.equal(firstDataRunAfter(drain.join('\n'), '2026-12-29T00:00:00Z'), null);
  assert.equal(firstDataRunAfter([...SLOT_RUN, ...drain, ...BETWEEN_SLOTS].join('\n'), '2026-12-29T18:00:00Z'), '2026-12-30 00:00:10');
  // A slot that ran before the deploy does not count.
  assert.equal(firstDataRunAfter(SLOT_RUN.join('\n'), '2026-12-29T19:00:00Z'), null);
  // A failed data job is not a run, whatever its discovery step says.
  assert.equal(firstDataRunAfter([SLOT_RUN[0].replace(' ok ', ' failed '), SLOT_RUN[1]].join('\n'), '2026-12-29T18:00:00Z'), null);
});

test('blanks already found are written even when the stored sources cannot be read', async () => {
  const gone = { ...live.after, main: { ...live.after.main, ipo: { ...live.after.main.ipo, lotSize: null } } };
  const got = await afterLive(releaseDir(), deps('success', { snapshot: async () => gone, readSources: async () => { throw new Error('queue busy'); } }));
  assert.equal(got.exit, 3);
  assert.match(got.text, /## Went blank: look now \(1\)/);
  assert.match(got.text, /five values NOT WRITTEN: queue busy/);
});
