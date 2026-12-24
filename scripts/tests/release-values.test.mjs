// Values below are captures of 24 Dec 2026: public API of ipodhan.com (875bc3ee), the offer documents' own lines,
// and Chittorgarh's Integris Medtech page. Each known-wrong case was found by hand that day (recent-pages check).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  lostReads,
  pageFlags,
  diffCells, filingLines, findInFiling, holdsBack, judge, pageCells, readSecondOpinion, renderReport, ruleFindings, secondOpinionText,
  summarize, withheldRows,
} from '../lib/release-values.mjs';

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
  const filings = [{ type: 'RHP', lines: filingLines('(₹ in lakhs)\nParticulars June 30, 2026 Fiscal 2026 Fiscal 2025 Fiscal 2024\nRevenue from Operations(1) 3,594.61 6,224.74 5,109.92 4,612.10') }];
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
  // Two years only: a three-year row under its header is the one statement case the check proves (tests below).
  const detail = { ipo: {}, page: { 'statement.Basic EPS.FY2025': '1.58', 'statement.Basic EPS.FY2026': '1.53' } };
  for (const [key, value] of [['ipo.closeDate', '2026-12-10'], ['page.statement.Basic EPS.FY2026', '1.53'], ['ipo.companyWebsite', 'https://www.example.co.in']]) {
    const verdict = judge({ key, value, detail, filings: [{ type: 'RHP', lines }] });
    assert.equal(verdict.verdict, 'not_provable', key);
    assert.match(verdict.note, /printed on RHP page 1 .*check by hand/, key);
    assert.equal(holdsBack([{ key, change: 'blanked', ...verdict }]).length, 1, key);
  }
});

// Oswal RHP shape: the header runs over several lines and a part-year column stands left of the full years.
test('a three-year row under a split header is proven, with its part-year column, and a wrong figure is not', () => {
  const lines = filingLines([
    '                                                        (₹ in million)',
    '                          Six months    Fiscal 2026   Fiscal 2025   Fiscal 2024',
    '  Particulars             period ended',
    '                          September 30,',
    '                             2026',
    ' Total Income              6,571.05      6,264.65      6,388.96      5,044.56',
  ].join('\n'));
  const page = { 'statement.Total income.FY2024': '504.46', 'statement.Total income.FY2025': '638.9', 'statement.Total income.FY2026': '626.47', 'statement.Total income.6M Sep 2026': '657.11' };
  const judged = (column, value, over = {}) => judge({ key: `page.statement.Total income.${column}`, value, detail: { page: { ...page, ...over } }, filings: [{ type: 'RHP', lines }] }).verdict;
  assert.equal(judged('FY2026', '626.47'), 'matches');
  assert.equal(judged('6M Sep 2026', '657.11'), 'not_provable'); // part-year months are not read from the header
  assert.equal(judged('6M Sep 2026', '626.47'), 'not_provable');
  assert.equal(judged('FY2026', '638.9', { 'statement.Total income.FY2026': '638.9', 'statement.Total income.FY2025': '626.47' }), 'not_provable');
});

// InCred prospectus: shares of revenue read as amounts "proved" a revenue of 9.97 to 9.99 crore.
test('a row of percentages never proves an amount', () => {
  const lines = filingLines([
    '                                         Fiscal 2026   Fiscal 2025   Fiscal 2024',
    '  Revenue from operations contributed by     99.85%        99.91%        99.72%',
  ].join('\n'));
  const page = { 'statement.Revenue from operations.FY2024': '9.97', 'statement.Revenue from operations.FY2025': '9.99', 'statement.Revenue from operations.FY2026': '9.99' };
  assert.equal(judge({ key: 'page.statement.Revenue from operations.FY2024', value: '9.97', detail: { page }, filings: [{ type: 'PROSPECTUS', lines }] }).verdict, 'not_provable');
});

// Independent review of PR 2246: a figure is proven only by its own row label, column header and stated unit.
const table = (...rows) => filingLines(['   (₹ in million)', '   Particulars            Fiscal 2026   Fiscal 2025   Fiscal 2024', ...rows].join('\n'));
const proof = (metric, values, lines) => {
  const page = Object.fromEntries(values.map((v, i) => [`statement.${metric}.FY${2026 - i}`, v]));
  return judge({ key: `page.statement.${metric}.FY2026`, value: values[0], detail: { page }, filings: [{ type: 'RHP', lines }] }).verdict;
};
const income = table('   Revenue from operations   6,147.70   6,304.20   4,877.50', '   Total income              6,264.65   6,388.96   5,044.56');

test('a neighbouring row never proves a metric', () => {
  assert.equal(proof('Revenue from operations', ['614.77', '630.42', '487.75'], income), 'matches');
  assert.equal(proof('Revenue from operations', ['626.47', '638.9', '504.46'], income), 'not_provable');
});

test('a "total revenue from operations" row never proves total income', () => {
  const lines = table('   Total Revenue from operations   6,147.70   6,304.20   4,877.50');
  assert.equal(proof('Total income', ['614.77', '630.42', '487.75'], lines), 'not_provable');
});

test('only the unit the table states proves an amount', () => {
  assert.equal(proof('Total income', ['626.47', '638.9', '504.46'], income), 'matches');
  assert.equal(proof('Total income', ['62.65', '63.89', '50.45'], income), 'not_provable');
  const bare = filingLines(['   Particulars     Fiscal 2026   Fiscal 2025   Fiscal 2024', '   Total income   6,264.65   6,388.96   5,044.56'].join('\n'));
  assert.equal(proof('Total income', ['626.47', '638.9', '504.46'], bare), 'not_provable');
});

test('a diluted row never proves basic EPS', () => {
  const eps = table('   Basic EPS (₹)      5.57   7.60   9.28', '   Diluted EPS (₹)    3.91   5.44   6.75');
  assert.equal(proof('Basic EPS', ['5.57', '7.6', '9.28'], eps), 'matches');
  assert.equal(proof('Basic EPS', ['3.91', '5.44', '6.75'], eps), 'not_provable');
});

test('a listed-peer figure is never proven by the script', () => {
  const lines = filingLines('Peer  P/E  EPS  RoNW\nAcme  10.00  5.00  12.00');
  assert.equal(judge({ key: 'peer[acme].eps', value: '5.00', detail: { peerCompanies: [] }, filings: [{ type: 'RHP', lines }] }).verdict, 'not_provable');
});
