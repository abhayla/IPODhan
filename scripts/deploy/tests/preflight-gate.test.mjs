import test from 'node:test';
import assert from 'node:assert/strict';
import { findPassingPreflight, checkFingerprint } from '../preflight-gate.mjs';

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

const FP = 'a'.repeat(64);
const job = (name) => ({ name });
test('fingerprint: the same state passes', () => {
  assert.equal(checkFingerprint({ jobs: [job('Capture x'), job(`Pre-flight fingerprint ${FP}`)] }, FP).ok, true);
});
test('fingerprint: a changed schema, ledger or flag set refuses', () => {
  const r = checkFingerprint({ jobs: [job(`Pre-flight fingerprint ${FP}`)] }, 'b'.repeat(64));
  assert.equal(r.ok, false);
  assert.match(r.reason, /changed since the pre-flight passed/);
});
test('fingerprint: a run with no stamp refuses (never a pass)', () => {
  assert.equal(checkFingerprint({ jobs: [job('Capture x')] }, FP).ok, false);
});
test('fingerprint: an uncomputable current state refuses', () => {
  assert.equal(checkFingerprint({ jobs: [job(`Pre-flight fingerprint ${FP}`)] }, '').ok, false);
});
test('fingerprint: a lookalike job name is not a stamp', () => {
  assert.equal(checkFingerprint({ jobs: [job(`x Pre-flight fingerprint ${FP}`)] }, FP).ok, false);
});
test('a passing run exposes its id for the job lookup', () => {
  assert.equal(findPassingPreflight([run({ id: 77 })], 'abc', 24, NOW).runId, 77);
});
