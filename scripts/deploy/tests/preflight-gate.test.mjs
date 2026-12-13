import test from 'node:test';
import assert from 'node:assert/strict';
import { findPassingPreflight } from '../preflight-gate.mjs';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const run = (o) => ({ head_sha: 'abc', display_title: 'Release pre-flight slot=prod', status: 'completed', conclusion: 'success', updated_at: '2026-12-14T10:00:00Z', html_url: 'u', ...o });

test('passes on a recent success for the sha', () => {
  assert.equal(findPassingPreflight({ workflow_runs: [run({})] }, 'abc', 24, NOW).ok, true);
});
test('refuses when no run exists for the sha', () => {
  const r = findPassingPreflight([run({ head_sha: 'other' })], 'abc', 24, NOW);
  assert.equal(r.ok, false);
  assert.match(r.reason, /no release-preflight run for slot=prod exists for abc/);
});
test('refuses a failed, cancelled or running run', () => {
  for (const o of [{ conclusion: 'failure' }, { conclusion: 'cancelled' }, { status: 'in_progress', conclusion: null }]) {
    assert.equal(findPassingPreflight([run(o)], 'abc', 24, NOW).ok, false);
  }
});
test('refuses a pass older than the limit', () => {
  const r = findPassingPreflight([run({ updated_at: '2026-12-12T10:00:00Z' })], 'abc', 24, NOW);
  assert.equal(r.ok, false);
  assert.match(r.reason, /older than 24 h/);
});
test('a staging run does not unlock prod', () => {
  const r = findPassingPreflight([run({ display_title: 'Release pre-flight slot=staging' })], 'abc', 24, NOW);
  assert.equal(r.ok, false);
});
test('a later pass wins over an earlier failure', () => {
  assert.equal(findPassingPreflight([run({ conclusion: 'failure' }), run({})], 'abc', 24, NOW).ok, true);
});
