// E-doc-nightly-list-reader: only new or grown document gaps of live IPOs are printed; a missing or old list is said.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyGaps, formatGaps } from '../lib/document-value-gaps.mjs';
import { parseList, newOrGrown, report } from '../ops/document-gaps-new.mjs';

const fail = (slug, field_name, o = {}) => ({ slug, status: 'OPEN', table_name: 'ipos', field_name, rule_id: 'r', extracted_value: '710', cause: 'why', ...o });
// The list exactly as the Actions log download gives it, after the echoed step script.
const log = (failures, unread = []) => ['\uFEFF2026-12-23T23:40:01.0000000Z \u001b[36;1mecho "UNMEASURED: echoed script"\u001b[0m',
  ...formatGaps(classifyGaps(failures, unread)).split('\n').map((l) => `2026-12-23T23:40:02.0000000Z ${l}\r`)].join('\n');
const doc = (slug) => ({ slug, status: 'UPCOMING', doc_type: 'RHP', extraction_status: 'FAILED' });
const NOW = new Date('2026-12-24T02:00:00Z');
const at = '2026-12-23T23:40:00Z';
const before = { at: '2026-12-22T23:40:00Z', log: log([fail('a-ltd', 'face_value')], [doc('b-ltd')]) };

test('only entries that are new, or more frequent, are printed, and only for live IPOs', () => {
  const latest = log([fail('a-ltd', 'face_value'), fail('a-ltd', 'lot_size'), fail('z-ltd', 'lot_size', { status: 'LISTED' })], [doc('b-ltd'), doc('b-ltd')]);
  const { code, text } = report([{ at, log: latest }, before], { now: NOW });
  assert.equal(code, 0);
  assert.match(text, /DOCUMENT GAPS: 2 new or grown, list of 2026-12-24 05:10 IST, since the list of 2026-12-23 05:10 IST/);
  assert.match(text, /a-ltd \(OPEN\) refused ipos\.lot_size: r: why \[read: 710\]/);
  assert.match(text, /b-ltd \(UPCOMING\) unread RHP \(was 1, now 2\): FAILED/);
  assert.doesNotMatch(text, /face_value|z-ltd/);
});

test('an unchanged list prints a zero line and nothing else', () => {
  const { code, text } = report([{ at, log: before.log }, before], { now: NOW });
  assert.equal(code, 0);
  assert.equal(text.split('\n').length, 1);
  assert.match(text, /0 new or grown/);
});

test('a missing list is never reported as nothing new', () => {
  assert.match(report([], { now: NOW }).text, /NOT CHECKED: list missing/);
  const unmeasured = { at, log: '2026-12-23T23:40:02.0000000Z UNMEASURED: the served release /x does not have the script yet' };
  const out = report([unmeasured, before], { now: NOW });
  assert.equal(out.code, 1);
  assert.match(out.text, /list missing in the run of 2026-12-24 05:10 IST: UNMEASURED: the served release/);
});

test('an old list is said to be old, and a cut list is unreadable', () => {
  const out = report([before], { now: NOW });
  assert.equal(out.code, 1);
  assert.match(out.text, /LIST IS OLD: the newest is from 2026-12-23 05:10 IST, 26 h ago/);
  assert.match(out.text, /no earlier list to compare/);
  assert.match(parseList(before.log.split('\n').slice(0, -1).join('\n')).problem, /cut: 1 of 2/);
});

test('an earlier run without a list is skipped, and a moved kind counts as new', () => {
  const out = report([{ at, log: before.log }, { at, log: 'nothing' }, before], { now: NOW });
  assert.match(out.text, /0 new or grown/);
  assert.equal(newOrGrown(parseList(log([fail('a-ltd', 'face_value')])).entries, parseList(log([fail('a-ltd', 'face_value', { extracted_value: null })])).entries).length, 1);
});
