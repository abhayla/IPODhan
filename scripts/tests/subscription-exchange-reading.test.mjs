import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareRows, marketMakerDiagnosis, verdict, REFRESH_MINUTES } from '../ops/subscription-exchange-reading.mjs';

const at = '2026-12-29T05:00:00.000Z';
const site = { timestamp: at, totalSubscription: '1.63', totalSharesBid: 100, qibSubscription: '0.66', qibSharesBid: 40 };
const row = (result, name) => result.rows.find((r) => r.name === name);

test('equal figures match, the exchange rounding of the site included', () => {
  const r = compareRows(site, { timestamp: at, totalSubscription: 1.6312, totalSharesBid: 100, qibSubscription: 0.66, qibSharesBid: 40 }, null);
  assert.equal(row(r, 'total').verdict, 'MATCH');
  assert.equal(row(r, 'qib').verdict, 'MATCH');
  assert.equal(row(r, 'retail').verdict, 'BOTH_BLANK');
  assert.equal(r.reference, 'NSE');
});

test('a difference at the same exchange time is DIFF; one refresh behind is not; older is', () => {
  assert.equal(verdict([1, 100], [2, 200], 0), 'DIFF');
  assert.equal(verdict([1, 100], [2, 200], 30), 'DIFF_WITHIN_ONE_REFRESH');
  assert.equal(verdict([1, 100], [2, 200], REFRESH_MINUTES + 1), 'DIFF');
  assert.equal(verdict([1, 100], [1, 101], 0), 'DIFF');
});

test('a blank is named for the side that is blank, and no shared value is never a match', () => {
  assert.equal(verdict([null, null], [2, 200], 0), 'SITE_BLANK');
  assert.equal(verdict([2, 200], [null, null], 0), 'EXCHANGE_BLANK');
  assert.equal(verdict([2, null], [null, 200], 0), 'NOT_COMPARABLE');
});

test("BSE judges only a BSE-only figure: its book is not the whole market", () => {
  const bse = { timestamp: at, totalSubscription: 0.18, totalSharesBid: 30 };
  assert.equal(compareRows({ ...site, scope: 'BSE_ONLY' }, null, bse).reference, 'BSE');
  for (const scope of ['CONSOLIDATED', 'NSE_ONLY']) {
    const r = compareRows({ ...site, scope }, null, bse);
    assert.equal(r.reference, null);
    assert.ok(r.rows.every((x) => x.verdict === 'NOT_CHECKED'));
  }
});

test('an exchange reading timed by our own fetch gives no lag excuse', () => {
  const r = compareRows(site, { timestamp: '2026-12-29T05:20:00.000Z', fetchTimed: true, totalSubscription: 2, totalSharesBid: 200 }, null);
  assert.equal(row(r, 'total').verdict, 'DIFF');
});

test('market maker diagnosis names the part of the OD-277 condition that failed', () => {
  const issueInfo = { dataList: [{ value: '(Including Market Maker portion of 1,31,200 Equity Shares)' }] };
  const sub = (bid, apps) => ({ srNo: '2.1(a)', noOfshareBid: bid, noofapplication: apps });
  assert.equal(marketMakerDiagnosis({ bidDetails: [sub('131200', '1')] }).result, 'NO_MARKET_MAKER_PORTION_IN_ISSUE_INFO');
  assert.equal(marketMakerDiagnosis({ issueInfo, bidDetails: [] }).result, 'NO_2.1(x)_SUB_ROWS');
  assert.equal(marketMakerDiagnosis({ issueInfo, bidDetails: [sub('131200', '2')] }).result, 'NO_SUB_ROW_WITH_THE_RESERVED_SHARES_AND_ONE_APPLICATION');
  assert.equal(marketMakerDiagnosis({ issueInfo, bidDetails: [sub('1,31,200', '1')] }).result, 'MARKET_MAKER_BID_VISIBLE');
});
