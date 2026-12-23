// Row E-proc-required-checks: only "Review lines" is required on main, so it must not pass
// while another PR workflow on the same head is unfinished or red.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluate, checkOnce, DRAFT_SKIP_MARK } from '../wait-for-pr-checks.mjs';
import { GATE_FILES } from '../review-tiers.mjs';

const run = (path, status, conclusion, id) => ({ id, workflow_id: path, path: `.github/workflows/${path}`, name: path, status, conclusion });

// Captured 2026-12-23 from `gh api repos/abhayla/IPODhan/actions/runs?head_sha=03b880dad3ce…`
// (PR 2083): the runs as they stood at 05:18:31Z, when auto-merge fired with PR Gate still running.
const AT_MERGE_2083 = [
  run('pr-gate.yml', 'in_progress', null, 1),
  run('secret-scan.yml', 'completed', 'success', 2),
  run('docs-gate.yml', 'completed', 'success', 3),
  run('lean-context-gate.yml', 'completed', 'success', 4),
  run('review-gate.yml', 'in_progress', null, 5),
];
const GREEN = AT_MERGE_2083.map((r) => (r.path.endsWith('pr-gate.yml') ? { ...r, status: 'completed', conclusion: 'success' } : r));
const withPrGate = (status, conclusion, id = 1) => [...GREEN.slice(1), run('pr-gate.yml', status, conclusion, id)];

test('PR 2083 at its merge time: still waiting on PR Gate', () => {
  const r = evaluate(AT_MERGE_2083);
  assert.equal(r.state, 'wait');
  assert.match(r.detail, /pr-gate/);
});

test('all other workflows green passes; its own run is ignored', () => {
  assert.equal(evaluate(GREEN).state, 'pass');
});

for (const bad of ['failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure', 'stale', null]) {
  test(`a completed run with conclusion ${bad} fails`, () => {
    assert.equal(evaluate(withPrGate('completed', bad)).state, 'fail');
  });
}

test('only the newest run of a workflow counts', () => {
  const older = run('lean-context-gate.yml', 'completed', 'cancelled', 0);
  assert.equal(evaluate([...GREEN, older]).state, 'pass');
  const newer = run('lean-context-gate.yml', 'completed', 'failure', 99);
  assert.equal(evaluate([...GREEN, newer]).state, 'fail');
});

test('no secret scan run yet (runs not created) is a wait, never a pass', () => {
  assert.equal(evaluate([]).state, 'wait');
  assert.equal(evaluate(GREEN.filter((r) => !r.path.endsWith('secret-scan.yml'))).state, 'wait');
});

const noSleep = { sleep: async () => {}, log: () => {} };

test('an unfinished check is not passed, after one reading and no waiting', async () => {
  let reads = 0;
  const r = await checkOnce({ fetchRuns: async () => { reads += 1; return AT_MERGE_2083; }, ...noSleep });
  assert.equal(r.state, 'fail');
  assert.match(r.detail, /NOT PASSED YET.*pr-gate/);
  assert.equal(reads, 1);
});

for (const late of ['queued', 'pending', 'waiting', 'requested']) {
  test(`a late-starting check (${late}) is not passed`, async () => {
    const r = await checkOnce({ fetchRuns: async () => withPrGate(late, null), ...noSleep });
    assert.equal(r.state, 'fail');
  });
}

test('red fails, all green passes', async () => {
  assert.equal((await checkOnce({ fetchRuns: async () => withPrGate('completed', 'failure'), ...noSleep })).state, 'fail');
  assert.equal((await checkOnce({ fetchRuns: async () => GREEN, ...noSleep })).state, 'pass');
});

test('repeated API errors fail; a single one is retried', async () => {
  let n = 0;
  const once = await checkOnce({ fetchRuns: async () => { if (n++ === 0) throw new Error('HTTP 502'); return GREEN; }, ...noSleep });
  assert.equal(once.state, 'pass');
  const always = await checkOnce({ fetchRuns: async () => { throw new Error('HTTP 403'); }, ...noSleep });
  assert.equal(always.state, 'fail');
  assert.match(always.detail, /HTTP 403/);
});

test('the script decides the required check, so changing it alone is tier 1', () => {
  assert.ok(GATE_FILES.includes('scripts/ci/wait-for-pr-checks.mjs'));
});

// Row E-ci-runner-queue: a draft's Document reader run skips the reader shards and still ends "success".
// It must never stand in for the full run that "ready for review" starts.
const readers = (status, conclusion, id, title) => ({ ...run('doc-reader-accuracy.yml', status, conclusion, id), display_title: title });
const DRAFT_SKIP = readers('completed', 'success', 10, `fix: a reader change ${DRAFT_SKIP_MARK}`);

test('ready PR, full run not created yet: the draft run does not count, so the gate fails', async () => {
  assert.equal(evaluate([...GREEN, DRAFT_SKIP]).state, 'wait');
  const r = await checkOnce({ fetchRuns: async () => [...GREEN, DRAFT_SKIP], ...noSleep });
  assert.equal(r.state, 'fail');
  assert.match(r.detail, /NOT PASSED YET.*reader shards not run/);
});

test('the full run after "ready for review" is waited for, then decides', () => {
  const full = (status, conclusion) => [...GREEN, DRAFT_SKIP, readers(status, conclusion, 11, 'fix: a reader change')];
  assert.equal(evaluate(full('queued', null)).state, 'wait');
  assert.equal(evaluate(full('completed', 'failure')).state, 'fail');
  assert.equal(evaluate(full('completed', 'success')).state, 'pass');
});

test('the workflow marks draft runs, skips only the shards, and runs on ready_for_review and by hand', () => {
  const yml = readFileSync(new URL('../../../.github/workflows/doc-reader-accuracy.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(yml, /types: \[opened, synchronize, reopened, ready_for_review\]/);
  assert.match(yml, /\n  workflow_dispatch:/);
  assert.ok(yml.split('\n').some((l) => l.startsWith('run-name:') && l.includes('github.event.pull_request.draft') && l.includes(DRAFT_SKIP_MARK)));
  const job = (name) => yml.split(`\n  ${name}:\n`)[1].split(/\n  [a-z]+:\n/)[0];
  for (const name of ['read', 'accuracy']) assert.match(job(name), /if: .*github\.event\.pull_request\.draft != true/);
  assert.doesNotMatch(job('documents'), /draft/);
});

// PR 2140, 23 Dec 2026: two events started two lean-context runs; the concurrency group kept the LOWER id and
// cancelled the higher one, so "newest id" read a cancelled run and the green PR stayed red until a hand re-run.
const lean = (id, conclusion, updated_at, status = 'completed') => ({ ...run('lean-context-gate.yml', status, conclusion, id), updated_at });
const without = GREEN.filter((r) => !r.path.endsWith('lean-context-gate.yml'));

test('a cancelled run is ignored when another run of that workflow outlived it', () => {
  const survivor = lean(51370507661, 'success', '2026-12-23T15:47:05Z');
  const cancelled = lean(51370508480, 'cancelled', '2026-12-23T15:34:30Z');
  assert.equal(evaluate([...without, survivor, cancelled]).state, 'pass');
  assert.equal(evaluate([...without, lean(1, null, '2026-12-23T15:40:00Z', 'in_progress'), cancelled]).state, 'wait');
});

test('a run cancelled after the earlier one had finished still fails', () => {
  const earlier = lean(1, 'success', '2026-12-23T15:00:00Z');
  assert.equal(evaluate([...without, earlier, lean(2, 'cancelled', '2026-12-23T15:30:00Z')]).state, 'fail');
});
