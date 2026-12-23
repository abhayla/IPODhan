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

test('each measure passes under its limit and fails at it', () => {
  const at = report({ waits: [45], mergesTotal: 10, mergesConflicted: 1, minutesTotal: 100, minutesDraft: 20 });
  assert.deepEqual(at.map((l) => l.split(':')[0]), ['FAIL', 'FAIL', 'FAIL']);
  const under = report({ waits: [44, 10, 200], mergesTotal: 11, mergesConflicted: 1, minutesTotal: 100, minutesDraft: 19 });
  assert.deepEqual(under.map((l) => l.split(':')[0]), ['PASS', 'PASS', 'PASS']);
  assert.match(under[0], /median 44 min, longest 200 min, 3 PRs/);
});

test('nothing to measure is never a PASS', () => {
  const none = report({ waits: [], mergesTotal: 0, mergesConflicted: 0, minutesTotal: 0, minutesDraft: 0 });
  assert.ok(none.every((l) => l.startsWith('NO DATA')));
});
