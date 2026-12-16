// Self-test of scripts/ci/review-mechanical.mjs (rule independent-review.md R10). Builtins only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ciReading, shaMatches, cutTiming, waiverOk } from '../review-mechanical.mjs';

test('ciReading names every non-green check and every missing required check', () => {
  const r = ciReading([
    { name: 'lint', status: 'completed', conclusion: 'success' },
    { name: 'unit', status: 'completed', conclusion: 'failure' },
    { name: 'e2e', status: 'in_progress', conclusion: null },
    { name: 'docs', status: 'completed', conclusion: 'skipped' },
  ], ['lint', 'Review lines']);
  assert.equal(r.ok, false);
  assert.deepEqual(r.bad, ['unit: failure', 'e2e: in_progress', 'Review lines: MISSING']);
  assert.equal(ciReading([{ name: 'a', status: 'completed', conclusion: 'success' }]).ok, true);
});

test('ciReading fails on zero check runs (conflicting PR)', () => {
  const r = ciReading([]);
  assert.equal(r.ok, false);
  assert.match(r.bad[0], /no check runs/);
});

test('shaMatches needs 7+ hex and a prefix of the head', () => {
  assert.equal(shaMatches('abcdef1', 'ABCDEF1234'), true);
  assert.equal(shaMatches('abcdef', 'abcdef1234'), false);
  assert.equal(shaMatches('abcdef2', 'abcdef1234'), false);
  assert.equal(shaMatches(undefined, 'abc'), false);
});

test('cutTiming: 2 h gap, HOTFIX, and unmeasured never passes', () => {
  const s = '2026-12-16T09:30:00Z';
  assert.equal(cutTiming({ started: s, plannedCut: '2026-12-16T11:30:00Z' }).ok, true);
  assert.equal(cutTiming({ started: s, plannedCut: '2026-12-16T11:29:00Z' }).ok, false);
  assert.equal(cutTiming({ started: s, plannedCut: '2026-12-16T13:00:00Z', branchCreated: '2026-12-16T10:00:00Z' }).ok, false);
  assert.equal(cutTiming({ started: s, plannedCut: '2026-12-16T09:40:00Z', hotfix: true }).ok, true);
  assert.equal(cutTiming({ plannedCut: '2026-12-16T11:30:00Z' }).ok, false);
  assert.equal(cutTiming({ started: s }).ok, false);
});

test('waiverOk requires the R5 wording with an IST time', () => {
  assert.equal(waiverOk('WAIVED: F2 cosmetic only coordinator (owner) 17:05 IST'), true);
  assert.equal(waiverOk('WAIVED: F2 cosmetic only coordinator (owner)'), false);
  assert.equal(waiverOk('WAIVED: F2 cosmetic only coordinator (owner) 17:05'), false);
  assert.equal(waiverOk('WAIVED: F2 cosmetic only author 17:05'), false);
});
