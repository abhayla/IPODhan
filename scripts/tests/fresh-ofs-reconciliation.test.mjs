// E-fl-fresh-ofs-check: c_fresh_ofs_reconciliation reads only stored values (never Chittorgarh report 82),
// says how many rows it examined, and never reports PASS having examined none.
// Real shape: Anjali Labtech on prod before PR 1768 held fresh 925 Cr + OFS 300 Cr against issue size 1100 Cr.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshOfsReconciliationState, summariseFreshOfsReconciliation } from '../lib/detection-floor-checks.mjs';

const CR = 10_000_000;
const clean = { slug: 'ok-ltd', issueSize: 1100 * CR, freshIssue: 925 * CR, ofsIssue: 175 * CR };
const anjali = { slug: 'anjali-labtech', issueSize: 1100 * CR, freshIssue: 925 * CR, ofsIssue: 300 * CR };

test('a pair that sums to the issue size is ok, a wrong OFS leg is a violation', () => {
  assert.equal(freshOfsReconciliationState(clean).state, 'ok');
  const v = freshOfsReconciliationState(anjali);
  assert.equal(v.state, 'violation');
  assert.match(v.reason, /off by 11\.36%/);
});

test('the limit is 0.5% of the issue size, inclusive of rounding noise', () => {
  assert.equal(freshOfsReconciliationState({ ...clean, ofsIssue: 175 * CR + 0.004 * 1100 * CR }).state, 'ok');
  assert.equal(freshOfsReconciliationState({ ...clean, ofsIssue: 175 * CR + 0.006 * 1100 * CR }).state, 'violation');
});

test('numeric strings from the database are read as numbers', () => {
  assert.equal(freshOfsReconciliationState({ issueSize: '11000000000.00', freshIssue: '9250000000.00', ofsIssue: '1750000000.00' }).state, 'ok');
});

test('a blank size or leg is unchecked as stored_null, a zero size or two zero legs as stored_zero', () => {
  assert.deepEqual(freshOfsReconciliationState({ ...clean, ofsIssue: null }), { state: 'unchecked', reason: 'stored_null' });
  assert.deepEqual(freshOfsReconciliationState({ ...clean, issueSize: null }), { state: 'unchecked', reason: 'stored_null' });
  assert.deepEqual(freshOfsReconciliationState({ ...clean, issueSize: 0 }), { state: 'unchecked', reason: 'stored_zero' });
  assert.deepEqual(freshOfsReconciliationState({ ...clean, freshIssue: 0, ofsIssue: 0 }), { state: 'unchecked', reason: 'stored_zero' });
});

test('a zero leg with the other leg equal to the size is ok (pure fresh or pure OFS issue)', () => {
  assert.equal(freshOfsReconciliationState({ ...clean, freshIssue: 1100 * CR, ofsIssue: 0 }).state, 'ok');
});

test('the summary names unchecked rows by reason and slug, and counts only examined rows', () => {
  const s = summariseFreshOfsReconciliation([clean, anjali, { slug: 'a', issueSize: null, freshIssue: 1, ofsIssue: 1 }, { slug: 'b', issueSize: 0, freshIssue: 1, ofsIssue: 1 }]);
  assert.equal(s.status, 'FAIL');
  assert.equal(s.examined, 2);
  assert.equal(s.skipped, 2);
  assert.deepEqual(s.unchecked, { stored_null: ['a'], stored_zero: ['b'] });
  assert.match(s.detail, /stored_null 1 \[a\]/);
  assert.match(s.detail, /stored_zero 1 \[b\]/);
});

test('nothing examined is UNVERIFIABLE, never PASS', () => {
  const s = summariseFreshOfsReconciliation([{ slug: 'a', issueSize: null, freshIssue: null, ofsIssue: null }]);
  assert.equal(s.status, 'UNVERIFIABLE');
  assert.match(s.detail, /NOT a pass/);
  assert.equal(summariseFreshOfsReconciliation([clean]).status, 'PASS');
});
