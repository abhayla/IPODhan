import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { judgeWorkflow, checkAll, formatLine, WATCHED } from '../ops/scheduled-staleness.mjs';

const NOW = new Date('2026-12-16T06:00:00Z');
const hAgo = (h) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

test('a completed run inside the limit is FRESH, whatever started it', () => {
  const j = judgeWorkflow([{ conclusion: 'success', created_at: hAgo(3), event: 'workflow_dispatch' }], NOW, 26);
  assert.equal(j.status, 'FRESH');
});
test('the newest completed run decides, not list order', () => {
  const j = judgeWorkflow([{ conclusion: 'success', created_at: hAgo(40) }, { conclusion: 'success', created_at: hAgo(5) }], NOW, 26);
  assert.equal(j.status, 'FRESH');
});
test('a completed run older than the limit is STALE (the 17 h late nightly of 15 Dec is still inside 26 h; 30 h is not)', () => {
  assert.equal(judgeWorkflow([{ conclusion: 'success', created_at: hAgo(30) }], NOW, 26).status, 'STALE');
  assert.equal(judgeWorkflow([{ conclusion: 'success', created_at: hAgo(26) }], NOW, 26).status, 'FRESH');
});
test('cancelled and skipped runs never count as fresh', () => {
  const j = judgeWorkflow([{ conclusion: 'skipped', created_at: hAgo(1) }, { conclusion: 'cancelled', created_at: hAgo(2) }, { conclusion: null, status: 'in_progress', created_at: hAgo(1) }], NOW, 26);
  assert.equal(j.status, 'STALE');
});
test('no runs at all is STALE; an unreadable list is UNKNOWN, never FRESH', () => {
  assert.equal(judgeWorkflow([], NOW, 26).status, 'STALE');
  assert.equal(judgeWorkflow(null, NOW, 26).status, 'UNKNOWN');
});
test('checkAll names every workflow and counts the not-fresh ones; a throwing fetch is UNKNOWN', async () => {
  const data = { 'a.yml': [{ conclusion: 'success', created_at: hAgo(2), event: 'schedule' }], 'b.yml': [{ conclusion: 'success', created_at: hAgo(50), event: 'schedule' }] };
  const { lines, bad } = await checkAll({
    now: NOW, watched: [{ file: 'a.yml', maxAgeHours: 26 }, { file: 'b.yml', maxAgeHours: 26 }, { file: 'c.yml', maxAgeHours: 26 }],
    fetchRuns: async (f) => { if (f === 'c.yml') throw new Error('HTTP 500'); return data[f]; },
  });
  assert.equal(bad, 2);
  assert.match(lines[0], /^FRESH a\.yml/);
  assert.match(lines[1], /^STALE b\.yml.*50\.0 h old/);
  assert.match(lines[2], /^UNKNOWN c\.yml.*HTTP 500/);
  assert.match(formatLine('x.yml', 26, { status: 'STALE', lastCompleted: null }), /no completed run/);
});
test('a STALE line shows the newest run of any outcome, so a failure is told apart from a late start', () => {
  const runs = [{ conclusion: 'cancelled', created_at: hAgo(4), event: 'schedule', id: 42 }, { conclusion: 'success', created_at: hAgo(60), event: 'workflow_dispatch', id: 7 }];
  const line = formatLine('f.yml', 26, judgeWorkflow(runs, NOW, 26));
  assert.match(line, /^STALE f\.yml/);
  assert.match(line, /newest run of any outcome: .* schedule cancelled id 42/);
});

test('a success on another branch is not FRESH (floor-reading succeeded once, on a claude/ branch)', () => {
  const j = judgeWorkflow([{ conclusion: 'success', created_at: hAgo(2), head_branch: 'claude/floor-triage-read', event: 'workflow_dispatch' }], NOW, 26);
  assert.equal(j.status, 'STALE');
  assert.equal(judgeWorkflow([{ conclusion: 'success', created_at: hAgo(2), head_branch: 'main' }], NOW, 26).status, 'FRESH');
});
test('times are also printed in IST', () => {
  const line = formatLine('f.yml', 26, judgeWorkflow([{ conclusion: 'success', created_at: '2026-12-14T09:33:49Z', head_branch: 'main', event: 'schedule' }], NOW, 26));
  assert.match(line, /2026-12-14 15:03 IST/);
});

test('every workflow with a schedule: block is watched (a new nightly cannot be added without a staleness limit)', () => {
  const dir = new URL('../../.github/workflows/', import.meta.url);
  const scheduled = readdirSync(dir).filter((f) => f.endsWith('.yml') && /^\s*schedule:\s*$/m.test(readFileSync(new URL(f, dir), 'utf8')) && f !== 'scheduled-staleness.yml');
  const watched = WATCHED.map((w) => w.file);
  for (const f of scheduled) assert.ok(watched.includes(f), `${f} has a schedule: block but is not in WATCHED`);
  assert.ok(scheduled.length >= 4);
});

test('a failed run on main counts as a completed reading and prints its conclusion (floor-delta exit 3 is a verdict, not a missing run)', () => {
  const j = judgeWorkflow([{ conclusion: 'failure', created_at: hAgo(5), head_branch: 'main', event: 'schedule' }], NOW, 26);
  assert.equal(j.status, 'FRESH');
  assert.match(formatLine('floor-reading.yml', 26, j), /^FRESH floor-reading\.yml: last completed run .*\(schedule, failure\)/);
  assert.equal(judgeWorkflow([{ conclusion: 'failure', created_at: hAgo(5), head_branch: 'claude/x' }], NOW, 26).status, 'STALE');
});

test('--now that cannot be parsed exits 2 instead of reading every workflow as fresh', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../ops/scheduled-staleness.mjs', import.meta.url)), '--repo', 'x/y', '--now', 'garbage'], { env: { ...process.env, GITHUB_TOKEN: 'x' }, encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--now must be an ISO instant/);
});

test('the test-site update workflow is watched for staleness', () => {
  assert.equal(WATCHED.find((w) => w.file === 'staging-auto.yml')?.maxAgeHours, 26);
});

test('an entry that names an event ignores runs started another way', async () => {
  const runs = [{ conclusion: 'success', created_at: hAgo(1), event: 'workflow_dispatch' }, { conclusion: 'success', created_at: hAgo(40), event: 'schedule' }];
  const { lines, bad } = await checkAll({ now: NOW, watched: [{ file: 'test.yml', maxAgeHours: 26, event: 'schedule' }], fetchRuns: async () => runs });
  assert.equal(bad, 1);
  assert.match(lines[0], /^STALE test\.yml.*40\.0 h old/);
});
