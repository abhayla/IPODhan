import { test } from 'node:test';
import assert from 'node:assert/strict';
import { median, draftAt, report } from '../ops/merge-health.mjs';

test('median of odd, even and empty lists', () => {
  assert.equal(median([50, 10, 30]), 30);
  assert.equal(median([10, 20, 30, 100]), 25);
  assert.equal(median([]), null);
});

test('draft state at a moment comes from the ready and back-to-draft events', () => {
  const ev = [{ event: 'ready_for_review', created_at: '2026-12-23T10:00:00Z' }, { event: 'convert_to_draft', created_at: '2026-12-23T12:00:00Z' }];
  assert.equal(draftAt(ev, '2026-12-23T09:00:00Z', false), true);
  assert.equal(draftAt(ev, '2026-12-23T11:00:00Z', true), false);
  assert.equal(draftAt(ev, '2026-12-23T13:00:00Z', false), true);
  assert.equal(draftAt([], '2026-12-23T13:00:00Z', true), true);
});

const ok = { waits: [44, 10, 200], mergesTotal: 11, mergesConflicted: 1, minutesTotal: 100, minutesDraft: 19 };

test('one line: PASS only when every measure is under its limit', () => {
  assert.match(report(ok), /^PASS: .*drafts 19%.*conflicted 9%.*median 44 min, longest 200 min, 3 PRs/);
  for (const bad of [{ waits: [45] }, { mergesConflicted: 2 }, { minutesDraft: 20 }]) {
    assert.match(report({ ...ok, ...bad }), /^FAIL: /);
  }
  assert.ok(!report(ok).includes('\n'));
});

test('group sizes and single merges with their reasons are on the line', () => {
  const line = report({ ...ok, groups: [6, 3], singles: [{ number: 2110, reason: 'for the 07:00 train' }] });
  assert.match(line, /group merges 2 \(sizes 6, 3\); single merges with a reason 1: #2110 \(for the 07:00 train\)/);
  assert.match(report(ok), /no group merge; no single merge with a reason/);
});

test('nothing to measure is never a PASS', () => {
  assert.match(report({ waits: [], mergesTotal: 0, mergesConflicted: 0, minutesTotal: 0, minutesDraft: 0 }), /^NO DATA: /);
  assert.match(report({ ...ok, waits: [] }), /^NO DATA: /);
});
