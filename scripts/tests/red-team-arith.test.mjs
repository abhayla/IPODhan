import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { windowRows, prodCount, falselyDone, staleRows, parseGuardLog, modelRule } from '../ops/red-team-arith.mjs';
import { forecastDay } from '../ops/lib/tracker-rows.mjs';

const NOW = new Date('2026-12-19T10:00:00Z');
const SCRIPT = fileURLToPath(new URL('../ops/red-team-arith.mjs', import.meta.url));

test('window keeps only rows updated inside the hours', () => {
  const rows = [{ id: 'a', updated_ts: '2026-12-19T08:00:00Z' }, { id: 'b', updated_ts: '2026-12-17T06:45:00Z' }, { id: 'c' }];
  assert.deepEqual(windowRows(rows, NOW, 24), ['a']);
});
test('prodCount takes the first number of the prod text', () => {
  assert.equal(prodCount({ prod: '6 blank now, 323 before the release' }), 6);
  assert.equal(prodCount({ prod: '0 left in this class; 9 accepted' }), 0);
  assert.equal(prodCount({ prod: '1,204 rows' }), 1204);
  assert.equal(prodCount({ prod: 'clean' }), null);
  assert.equal(prodCount({ prod: 'in A6 and E1683, after release 2: 4 left' }), 4);
  assert.equal(prodCount({ prod: 'PR 1780 and OD-187 only' }), null);
});
test('a done row with production count above 0 is falsely done; no number is unparsed, not ok', () => {
  const rows = [{ id: 'x', triage: 'DONE', prod: '3 left' }, { id: 'y', truth: 'DONE', prod: '0 left' }, { id: 'z', status: 'Verified on production', prod: 'fine' }, { id: 'o', prod: '5 left' }];
  const r = falselyDone(rows);
  assert.equal(r.out.length, 1);
  assert.match(r.out[0], /^x /);
  assert.deepEqual(r.unparsed, ['z']);
});
test('forecast day prefers the ISO forecast, falls back to the eta text', () => {
  assert.equal(forecastDay({ current_forecast: '2026-12-20', eta: 'Tue 15 Dec' }, NOW), '2026-12-20');
  assert.equal(forecastDay({ current_forecast: 'Done', eta: 'Tue 15 Dec (estimate)' }, NOW), '2026-12-15');
  assert.equal(forecastDay({ eta: 'soon' }, NOW), null);
  assert.equal(forecastDay({ eta: 'Fri 2 Jan (estimate)' }, NOW), '2027-01-02');
});
test('stale working_now, past ETA and missing owner are found on open rows only', () => {
  const rows = [
    { id: 'w', working_now: true, updated_ts: '2026-12-17T00:00:00Z', owner: 'T', current_forecast: '2026-12-25' },
    { id: 'e', owner: 'T', current_forecast: '2026-12-18', updated_ts: '2026-12-19T09:00:00Z' },
    { id: 'n', owner: '', current_forecast: '2026-12-25' },
    { id: 'd', triage: 'DONE', working_now: true, updated_ts: '2026-12-01T00:00:00Z', current_forecast: '2026-12-01' },
  ];
  const s = staleRows(rows, NOW, 24);
  assert.deepEqual(s.staleWorking, ['w']);
  assert.deepEqual(s.pastEta, ['e (2026-12-18)']);
  assert.deepEqual(s.noOwner, ['n']);
});
test('guard COUNT lines split WORSE from NEW-ENTITY (signal-ownership R1)', () => {
  const log = [
    'noise',
    '  COUNT freshIssueCr blank: 0 -> 4 | WORSE (in both runs): none | NEW-ENTITY (not in baseline): a-ltd, b-ltd',
    '  COUNT lot differ: 2 -> 3 | WORSE (in both runs): c-ltd | NEW-ENTITY (not in baseline): none',
  ].join('\n');
  const c = parseGuardLog(log);
  assert.equal(c.length, 2);
  assert.deepEqual(c[0].worse, []);
  assert.deepEqual(c[0].newEntities, ['a-ltd', 'b-ltd']);
  assert.deepEqual(c[1].worse, ['c-ltd']);
});
test('model rule: empty model, same model as author, Fable briefs; seed records ignored', () => {
  const m = modelRule(
    [{ id: 'r1', model: 'opus', author_model: 'sonnet' }, { id: 'r2', model: 'sonnet', author_model: 'sonnet' }, { id: 'r3', model: '' }, { id: 'r4', model: 'fable', author_model: 'sonnet' }, { id: 'r5', seed: true }],
    [{ name: 'a.md', text: 'model: opus' }, { name: 'b.md', text: 'name: b\nmodel: fable-5-2' }],
  );
  assert.deepEqual(m.sameModel, ['r2']);
  const mixed = modelRule([{ id: 'x', model: 'claude-sonnet-5-5', author_model: 'sonnet-5.5' }, { id: 'y', model: 'Opus 5.5', author_model: 'sonnet-5.5' }], []);
  assert.deepEqual(mixed.sameModel, ['x']);
  assert.deepEqual(m.noModel, ['r3']);
  assert.deepEqual(m.fable, ['r4']);
  assert.deepEqual(m.fableBriefs, ['b.md']);
});
test('CLI: missing inputs print unmeasured, never ok; no input exits 2', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rta-'));
  const f = join(dir, 't.jsonl');
  writeFileSync(f, JSON.stringify({ id: 'A', data: { id: 'A', owner: 'T', updated_ts: '2026-12-19T09:00:00Z', current_forecast: '2026-12-25' } }));
  const r = spawnSync('node', [SCRIPT, '--tracker', f, '--agents-dir', join(dir, 'none'), '--now', NOW.toISOString()], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^ok: window 1 of 1/);
  assert.match(r.stdout, /unmeasured: 1 \(no --guard-log\)/);
  assert.match(r.stdout, /unmeasured: 5b/);
  assert.equal(spawnSync('node', [SCRIPT], { encoding: 'utf8' }).status, 2);
});
