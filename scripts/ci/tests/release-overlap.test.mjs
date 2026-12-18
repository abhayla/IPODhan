import test from 'node:test';
import assert from 'node:assert/strict';
import { prNumber, overlaps, hasOpusPass, isExemptBody, unreviewed } from '../release-overlap.mjs';

test('prNumber reads the squash suffix', () => {
  assert.equal(prNumber('fix(x): y (#1978)'), 1978);
  assert.equal(prNumber('chore: no pr'), null);
});

test('overlaps lists only files touched by 2+ PRs', () => {
  const r = overlaps([
    { pr: 1, files: ['a', 'b'] },
    { pr: 1, files: ['a'] },
    { pr: 2, files: ['b', 'c'] },
  ]);
  assert.deepEqual(r, [{ file: 'b', prs: [1, 2] }]);
});

test('unreviewed: missing body is unreviewed, PASS and exempt are not', () => {
  const bodies = { 1: 'Review: PASS @ abcdef123456', 2: 'Review tier: exempt', 3: 'text' };
  assert.deepEqual(unreviewed([1, 2, 3, 4], bodies), [3, 4]);
  assert.equal(hasOpusPass('Review: PASS @ abc'), false);
  assert.equal(isExemptBody(undefined), false);
});
