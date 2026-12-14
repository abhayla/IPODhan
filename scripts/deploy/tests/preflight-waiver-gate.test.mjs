import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkWaiver } from '../preflight-waiver-gate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const SHA = 'a'.repeat(12) + 'b'.repeat(28);
const OTHER = 'c'.repeat(40);
const REASON = 'prod DB reachable only from runner, preflight cannot run';
const GOOD = `B24c@${SHA.slice(0, 12)}: ${REASON}`;

test('accepts <row>@<12 hex of this sha>: reason', () => {
  const r = checkWaiver(GOOD, SHA);
  assert.equal(r.ok, true);
  assert.equal(r.row, 'B24c');
});

test('refuses the same waiver for another sha', () => {
  assert.equal(checkWaiver(GOOD, OTHER).ok, false);
});

test('refuses a bare 20+ char reason (the old shape)', () => {
  assert.equal(checkWaiver(REASON, SHA).ok, false);
});

test('refuses short reason, missing space, bad row id, uppercase hex, empty', () => {
  assert.equal(checkWaiver(`B24c@${SHA.slice(0, 12)}: too short`, SHA).ok, false);
  assert.equal(checkWaiver(`B24c@${SHA.slice(0, 12)}:${REASON}`, SHA).ok, false);
  assert.equal(checkWaiver(`1B24@${SHA.slice(0, 12)}: ${REASON}`, SHA).ok, false);
  assert.equal(checkWaiver(`B24c@${SHA.slice(0, 12).toUpperCase()}: ${REASON}`, SHA).ok, false);
  assert.equal(checkWaiver('', SHA).ok, false);
  assert.equal(checkWaiver(undefined, SHA).ok, false);
});

test('ROLLBACK in any case is reserved', () => {
  for (const id of ['ROLLBACK', 'rollback', 'Rollback']) {
    assert.equal(checkWaiver(`${id}@${SHA.slice(0, 12)}: ${REASON}`, SHA).ok, false);
  }
});

test('a pasted template with placeholders is refused (D-B24c-6)', () => {
  const printed = `<row>@${SHA.slice(0, 12)}: <written reason, 20+ chars>`;
  assert.equal(checkWaiver(printed, SHA).ok, false);
  assert.equal(checkWaiver(`B24c@${SHA.slice(0, 12)}: <written reason, 20+ chars>`, SHA).ok, false);
});

test('a non-40-hex sha is refused', () => {
  assert.equal(checkWaiver(GOOD, 'abc').ok, false);
});

test('refusal prints length, never the raw text', () => {
  const secret = 'S3CRET-token-typed-by-mistake';
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/deploy/preflight-waiver-gate.mjs'), SHA], { // install-order-ok: node script under test, no install needed
    env: { ...process.env, WAIVER: secret }, encoding: 'utf8',
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /PREFLIGHT_WAIVER_REFUSED/);
  assert.ok(!r.stderr.includes(secret));
  assert.match(r.stderr, new RegExp(`input length ${secret.length}`));
});

test('CLI accepts and prints PREFLIGHT_WAIVED; no sha is usage error 2', () => {
  const gate = path.join(ROOT, 'scripts/deploy/preflight-waiver-gate.mjs');
  const ok = spawnSync(process.execPath, [gate, SHA], { env: { ...process.env, WAIVER: GOOD }, encoding: 'utf8' }); // install-order-ok: node script under test
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, new RegExp(`PREFLIGHT_WAIVED row=B24c sha=${SHA}`));
  const bad = spawnSync(process.execPath, [gate], { env: { ...process.env, WAIVER: GOOD }, encoding: 'utf8' }); // install-order-ok: node script under test
  assert.equal(bad.status, 2);
});

test('deploy-linux.yml: waiver gate runs in the decide pre-flight step, before the exemption, no tag fallback', () => {
  const y = fs.readFileSync(path.join(ROOT, '.github/workflows/deploy-linux.yml'), 'utf8');
  const start = y.indexOf('- name: Require a passing release pre-flight (slot=prod)');
  assert.ok(start > 0, 'pre-flight step present');
  const step = y.slice(start, y.indexOf('\n      # A `mode=manual`', start));
  assert.match(step, /WAIVER: \$\{\{ inputs\.preflight_waiver \}\}/);
  const run = step.slice(step.indexOf('run: |'));
  assert.ok(!run.includes('${{'), 'no expression inside run:');
  const iGate = run.indexOf('preflight-waiver-gate.mjs');
  const iExempt = run.indexOf('is-rollback-or-redeploy.sh');
  assert.ok(iGate > 0 && iExempt > iGate, 'waiver gate before the exemption');
  assert.match(run, /is-rollback-or-redeploy\.sh "\$SHA" \|\| RC=\$\?/);
  assert.ok(!/git tag --list/.test(run), 'no prod-* tag fallback');
  assert.match(run, /preflight-gate\.mjs/);
});
