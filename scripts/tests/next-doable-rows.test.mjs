import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pickRows, classify } from '../ops/next-doable-rows.mjs';
import { parseExport } from '../ops/lib/tracker-rows.mjs';

const NOW = new Date('2026-12-19T10:00:00Z');
const SCRIPT = fileURLToPath(new URL('../ops/next-doable-rows.mjs', import.meta.url));
const row = (o) => ({ rank_status: 'APPROVED', owner: '', ...o });

test('orders by group number then rank, not by string order (G10 after G2)', () => {
  const rows = [row({ id: 'c', rc_group: 'G10', rank: 1 }), row({ id: 'b', rc_group: 'G2', rank: 9 }), row({ id: 'a', rc_group: 'G2', rank: 3 })];
  assert.deepEqual(pickRows(rows, { now: NOW }).picked.map((r) => r.id), ['a', 'b', 'c']);
});
test('skips done, blocked (with reason), needs_abhay and not-approved rows', () => {
  const rows = [
    row({ id: 'd', rc_group: 'G1', rank: 1, triage: 'DONE' }),
    row({ id: 'b', rc_group: 'G1', rank: 2, triage: 'BLOCKED', triage_note: 'waits on A7' }),
    row({ id: 'n', rc_group: 'G1', rank: 3, needs_abhay: true, next_step: 'paste on server' }),
    row({ id: 'u', rc_group: 'G1', rank: 4, rank_status: 'PROPOSED' }),
    row({ id: 'ok', rc_group: 'G5', rank: 9 }),
  ];
  const res = pickRows(rows, { now: NOW });
  assert.deepEqual(res.picked.map((r) => r.id), ['ok']);
  assert.deepEqual(res.blocked.map((b) => [b.id, b.reason]), [['b', 'waits on A7'], ['n', 'needs Abhay: paste on server']]);
  assert.deepEqual(res.counts, { done: 1, blocked: 2, unranked: 1, owned: 0, doable: 1 });
});
test('an owner who is active is skipped; an owner silent past the limit is picked and flagged', () => {
  const fresh = row({ id: 'f', owner: 'thread X', updated_ts: '2026-12-19T08:00:00Z' });
  const working = row({ id: 'w', owner: 'thread X', working_now: true, updated_ts: '2026-12-01T00:00:00Z' });
  const stale = row({ id: 's', owner: 'thread X', updated_ts: '2026-12-17T06:45:00Z' });
  assert.equal(classify(fresh, NOW, 24).kind, 'owned');
  assert.equal(classify(working, NOW, 24).kind, 'owned');
  const res = pickRows([stale], { now: NOW });
  assert.equal(res.picked[0].staleOwner, true);
});
test('rows without group or rank sort last and do not crash', () => {
  const res = pickRows([row({ id: 'x' }), row({ id: 'y', rc_group: 'G1', rank: 5 })], { now: NOW });
  assert.deepEqual(res.picked.map((r) => r.id), ['y', 'x']);
});
test('--top limits the list', () => {
  const rows = [1, 2, 3].map((n) => row({ id: `r${n}`, rc_group: 'G1', rank: n }));
  assert.equal(pickRows(rows, { now: NOW, top: 2 }).picked.length, 2);
});
test('parseExport reads JSON lines with {data} wrappers and plain arrays', () => {
  assert.equal(parseExport('{"id":"A","data":{"id":"A","rank":1}}\n{"id":"B","data":{"rank":2}}')[1].id, 'B');
  assert.equal(parseExport('[{"id":"Z"}]')[0].id, 'Z');
});
test('CLI prints the top rows and the blocked reasons; usage error exits 2', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ndr-'));
  const f = join(dir, 't.jsonl');
  writeFileSync(f, [row({ id: 'A', rc_group: 'G1', rank: 1, title: 'T' }), row({ id: 'B', triage: 'BLOCKED', triage_note: 'why' })].map((d) => JSON.stringify({ id: d.id, data: d })).join('\n'));
  const r = spawnSync('node', [SCRIPT, f, '--now', NOW.toISOString()], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /A {2}G1 {2}rank 1 {2}T/);
  assert.match(r.stdout, /B .*why/);
  assert.equal(spawnSync('node', [SCRIPT], { encoding: 'utf8' }).status, 2);
});
