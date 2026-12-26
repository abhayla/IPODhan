// Row E-ci-runner-queue: the re-run that replaces the gate's waiting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { plan, rerunGate, sweepPlan, sweep } from '../review-rerun.mjs';

const run = (file, status, conclusion, id) => ({ id, workflow_id: file, path: `.github/workflows/${file}`, name: file, status, conclusion });
const green = [run('secret-scan.yml', 'completed', 'success', 1), run('pr-gate.yml', 'completed', 'success', 2)];
const gate = (status, conclusion, id = 9) => run('review-gate.yml', status, conclusion, id);

test('all green and a red gate on the current head: re-run the newest gate run', () => {
  const r = plan([...green, gate('completed', 'failure', 8), gate('completed', 'failure', 9)], ['abc'], 'abc');
  assert.deepEqual([r.action, r.id], ['rerun', 9]);
});

test('no re-run while a check is red or unfinished', () => {
  for (const other of [run('docs-gate.yml', 'completed', 'failure', 3), run('docs-gate.yml', 'completed', 'cancelled', 3), run('docs-gate.yml', 'queued', null, 3)]) {
    assert.equal(plan([...green, other, gate('completed', 'failure')], ['abc'], 'abc').action, 'skip');
  }
});

test('never re-runs the gate of an old head', () => {
  assert.equal(plan([...green, gate('completed', 'failure')], ['def'], 'abc').action, 'skip');
});

test('passed or not yet started gate is left alone; a running one is polled', () => {
  assert.equal(plan([...green, gate('completed', 'success')], ['abc'], 'abc').action, 'skip');
  assert.equal(plan([...green, gate('queued', null)], ['abc'], 'abc').action, 'skip');
  assert.equal(plan([...green, gate('in_progress', null)], ['abc'], 'abc').action, 'poll');
});

test('a gate that was still running and then ends red is re-run', async () => {
  const seq = [[...green, gate('in_progress', null)], [...green, gate('completed', 'failure')]];
  const reran = [];
  await rerunGate({ sha: 'abc', fetchRuns: async () => seq.shift(), fetchOpenPrHeads: async () => ['abc'], rerun: async (id) => reran.push(id), sleep: async () => {}, log: () => {} });
  assert.deepEqual(reran, [9]);
});

test('the re-run workflow lists every pull_request workflow except the gate itself', () => {
  const dir = new URL('../../../.github/workflows/', import.meta.url);
  const names = readdirSync(dir)
    .filter((f) => f !== 'review-gate.yml')
    .map((f) => readFileSync(new URL(f, dir), 'utf8').replace(/\r/g, ''))
    .filter((y) => /^  pull_request(_target)?:/m.test(y))
    .map((y) => /^name:\s*(.+)$/m.exec(y)[1].trim());
  const listed = /workflows:\n((?:      - .+\n)+)/.exec(readFileSync(new URL('review-rerun.yml', dir), 'utf8').replace(/\r/g, ''))[1]
    .trim().split('\n').map((l) => l.replace(/^\s*- /, ''));
  assert.deepEqual(listed.sort(), names.sort());
});

test('the sweep re-runs a red gate once, after the hour', () => {
  const now = Date.parse('2026-12-29T10:00:00Z');
  const head = 'a'.repeat(40);
  const pr = { number: 1, head: { sha: head }, body: `Review: PASS @ ${head.slice(0, 12)}`, updated_at: '2026-12-29T08:30:00Z' };
  const runs = (ran) => [...green, { ...gate('completed', 'failure'), updated_at: ran }];
  assert.equal(sweepPlan(pr, runs('2026-12-29T08:31:00Z'), now), 9);
  assert.equal(sweepPlan(pr, runs('2026-12-29T09:31:00Z'), now), null);
  assert.equal(sweepPlan({ ...pr, draft: true }, runs('2026-12-29T08:31:00Z'), now), null);
  assert.equal(sweepPlan({ ...pr, body: `${pr.body}\nHold: release` }, runs('2026-12-29T08:31:00Z'), now), null);
});

test('one failed PR does not end the sweep, and the sweep still ends red', async () => {
  const now = Date.parse('2026-12-29T10:00:00Z');
  const mk = (number) => { const head = `${number}`.repeat(40); return { number, head: { sha: head }, body: `Review: PASS @ ${head.slice(0, 12)}`, updated_at: '2026-12-29T08:30:00Z' }; };
  const reran = [];
  const logs = [];
  await assert.rejects(sweep({
    openPrs: async () => [mk(1), mk(2)],
    fetchRuns: async (sha) => { if (sha.startsWith('1')) throw new Error('HTTP 502'); return [...green, { ...gate('completed', 'failure'), updated_at: '2026-12-29T08:31:00Z' }]; },
    rerun: async (id) => reran.push(id), now, log: (l) => logs.push(l),
  }), /#1/);
  assert.deepEqual(reran, [9]);
  assert.match(logs.join('\n'), /#1.*HTTP 502/);
});
