// Tests for scripts/deploy/final-review-gate.mjs and the step that calls it (OD-200, row E-final-review-input).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkFinalReview } from '../final-review-gate.mjs';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const H12 = SHA.slice(0, 12);
// install-order-ok: builtins-only script, resolved from this file's URL
const GATE = new URL('../final-review-gate.mjs', import.meta.url).pathname;
const ok = (...a) => checkFinalReview(...a).ok;

// A releases folder shaped like /var/www/ipodhan/releases: { 'name': ['.deploy-complete', ...] }.
function releases(dirs) {
  const root = mkdtempSync(join(tmpdir(), 'releases-'));
  for (const [name, markers] of Object.entries(dirs)) {
    mkdirSync(join(root, name));
    for (const m of markers) writeFileSync(join(root, name, m), '');
  }
  return root;
}
const stamped = (hex, n = 1) => `2026123${n}-101010-${hex}`;
const PROVEN = releases({ [stamped(SHA.slice(0, 10))]: ['.deploy-complete'] });

test('an ordinary pointer for this sha is accepted in both states', () => {
  assert.equal(ok(`R6@${H12}`, SHA, 'forward', '0'), true);
  assert.equal(ok(`R6@${H12}`, SHA, 'unknown', '0'), true);
  assert.equal(ok(`release-6_final@${H12}`, SHA, 'forward', '0'), true);
});

test('missing, empty, wrong shape and wrong sha are refused', () => {
  for (const v of [undefined, '', 'R6', `R6@`, `@${H12}`, `R6@${H12.slice(0, 11)}`, `R6@${H12}a`, `R6@${H12.toUpperCase()}`,
    `R6@fedcba987654`, `R6@@${H12}`, ` R6@${H12}`, `R6@${H12} `, `R 6@${H12}`, `R6'@${H12}`, `R$(id)@${H12}`, `R6;ls@${H12}`, `R6\n@${H12}`, `1R@${H12}`]) {
    assert.equal(ok(v, SHA, 'forward', '0'), false, JSON.stringify(v));
  }
});

test('a pointer for another commit that shares nothing with the sha is refused', () => {
  assert.equal(ok('R6@ffffffffffff', SHA, 'forward', '0'), false);
});

test('the sha argument must be a full 40-hex commit id; the state must be forward or unknown', () => {
  assert.equal(ok(`R6@${H12}`, H12, 'forward', '0'), false);
  assert.equal(ok(`R6@${H12}`, SHA, '', '0'), false);
  assert.equal(ok(`R6@${H12}`, SHA, undefined, '0'), false);
  assert.equal(ok(`R6@${H12}`, SHA, 'Forward', '0'), false);
});

test('ROLLBACK: accepted only in state unknown with a waiver of 20+ characters', () => {
  const v = `ROLLBACK@${H12}`;
  assert.equal(ok(v, SHA, 'unknown', '20', PROVEN), true);
  assert.equal(ok(v, SHA, 'unknown', '120', PROVEN), true);
  assert.equal(ok(v, SHA, 'unknown', '19', PROVEN), false);
  assert.equal(ok(v, SHA, 'unknown', '0', PROVEN), false);
  for (const w of [undefined, '', '20abc', '-1', '1e9', ' 20', '20.0']) assert.equal(ok(v, SHA, 'unknown', w, PROVEN), false, String(w));
  assert.equal(ok('ROLLBACK@ffffffffffff', SHA, 'unknown', '20', PROVEN), false);
  assert.equal(ok(v, SHA, 'forward', '500', PROVEN), false);
});

const V = `ROLLBACK@${H12}`;
const rollback = (dir) => checkFinalReview(V, SHA, 'unknown', '30', dir);

test('ROLLBACK: a newer version that never ran on the live site is refused', () => {
  const dir = releases({ [stamped('fedcba9876')]: ['.deploy-complete'] });
  const r = rollback(dir);
  assert.equal(r.ok, false);
  assert.match(r.reason, /never ran on the live site/);
  assert.match(r.reason, /fedcba9876/, 'names the versions that can be used');
  assert.match(r.reason, /<release row id>@/, 'names the other way out');
});

test('ROLLBACK: auto-rolled-back, unfinished, badly named and empty records prove nothing', () => {
  const short = SHA.slice(0, 10);
  for (const dirs of [
    {},
    { [stamped(short)]: [] },
    { [stamped(short)]: ['.deploy-rolled-back'] },
    { [stamped(short)]: ['.deploy-complete', '.deploy-rolled-back'] },
    { [short]: ['.deploy-complete'] },
    { [stamped(SHA.slice(0, 6))]: ['.deploy-complete'] },
    { [`${stamped(short)}.tmp`]: ['.deploy-complete'] },
  ]) {
    assert.equal(rollback(releases(dirs)).ok, false, JSON.stringify(dirs));
  }
});

test('ROLLBACK: one completed run of the version is enough, even beside a failed one', () => {
  const short = SHA.slice(0, 10);
  const dir = releases({ [stamped(short, 1)]: ['.deploy-complete'], [stamped(short, 2)]: ['.deploy-rolled-back'] });
  assert.equal(rollback(dir).ok, true);
});

test('ROLLBACK: no record folder argument, or a folder that cannot be read, is refused with the reason', () => {
  for (const dir of [undefined, '', join(tmpdir(), 'no-such-releases-folder')]) {
    const r = rollback(dir);
    assert.equal(r.ok, false, String(dir));
    assert.match(r.reason, /record of live deploys could not be read/);
    assert.match(r.reason, /<release row id>@/);
  }
});

test('an ordinary pointer does not depend on the record folder', () => {
  assert.equal(ok(`R6@${H12}`, SHA, 'unknown', '0', '/no-such-folder'), true);
  assert.equal(ok(`R6@${H12}`, SHA, 'forward', '0'), true);
});

test('the command line: ROLLBACK exits 1 for a never-deployed sha and 0 for one that ran live', () => {
  const run = (dir) =>
    // install-order-ok: builtins-only script, path resolved from this file's URL
    spawnSync(process.execPath, [GATE, V, SHA, 'unknown', '30', dir], { encoding: 'utf8' });
  const bad = run(releases({}));
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /FINAL_REVIEW_REFUSED/);
  const good = run(PROVEN);
  assert.equal(good.status, 0);
  assert.match(good.stdout, /FINAL_REVIEW_ACCEPTED pointer=ROLLBACK@/);
});

test('the command line prints the versions proven on the server on every run that is given the folder', () => {
  // install-order-ok: builtins-only script, path resolved from this file's URL
  const r = spawnSync(process.execPath, [GATE, `R6@${H12}`, SHA, 'forward', '0', PROVEN], { encoding: 'utf8' });
  assert.match(r.stdout, new RegExp(`FINAL_REVIEW_PROVEN_ON_SERVER ${SHA.slice(0, 10)}`));
});

test('any other spelling of rollback is reserved', () => {
  for (const r of ['rollback', 'Rollback', 'RollBack', 'rOLLBACK']) {
    assert.equal(ok(`${r}@${H12}`, SHA, 'unknown', '50', PROVEN), false, r);
  }
});

test('a refusal never echoes the raw input', () => {
  const marker = 'SECRETMARKER-xyz';
  // install-order-ok: builtins-only script, path resolved from this file's URL
  const r = spawnSync(process.execPath, [GATE, `${marker}!@${H12}`, SHA, 'forward', '0'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.ok(!(r.stdout + r.stderr).includes(marker));
  assert.match(r.stderr, /input length \d+/);
  assert.match(r.stderr, new RegExp(`expected <release row id>@${H12}`));
});

test('the command line: accepted prints the pointer and the full sha, bad usage exits 2', () => {
  // install-order-ok: builtins-only script, path resolved from this file's URL
  const good = spawnSync(process.execPath, [GATE, `R6@${H12}`, SHA, 'forward', '0'], { encoding: 'utf8' });
  assert.equal(good.status, 0);
  assert.match(good.stdout, new RegExp(`FINAL_REVIEW_ACCEPTED pointer=R6@${H12} sha=${SHA}`));
  // install-order-ok: builtins-only script, path resolved from this file's URL
  assert.equal(spawnSync(process.execPath, [GATE], { encoding: 'utf8' }).status, 2);
});

const wf = readFileSync(new URL('../../../.github/workflows/deploy-linux.yml', import.meta.url), 'utf8');
const stepAt = wf.indexOf('- name: Require the final release check pointer (slot=prod)');
const preflightAt = wf.indexOf('- name: Require a passing release pre-flight (slot=prod)');
const stepText = wf.slice(stepAt, preflightAt);

test('deploy-linux.yml: the input and the step exist, before the pre-flight step, slot=prod only', () => {
  assert.match(wf, /\n {6}final_review:\n {8}description:/);
  assert.ok(stepAt > 0 && preflightAt > stepAt, 'step missing or after the pre-flight step');
  assert.match(stepText, /if: inputs\.slot == 'prod'/);
});

test('deploy-linux.yml: input and waiver reach the scripts through env only; the gate gets the waiver LENGTH', () => {
  assert.match(stepText, /FINAL_REVIEW: \$\{\{ inputs\.final_review \}\}/);
  assert.match(stepText, /WAIVER: \$\{\{ inputs\.preflight_waiver \}\}/);
  const run = stepText.slice(stepText.indexOf('run: |'));
  assert.ok(!run.includes('${{'), 'an expression inside run: would inline free text into the shell');
  assert.match(run, /"\$\{#WAIVER\}"/);
  assert.match(run, /final-review-gate\.mjs "\$FINAL_REVIEW" "\$SHA" "\$STATE" "\$\{#WAIVER\}" \/var\/www\/ipodhan\/releases/);
});

test('deploy-linux.yml: any exemption-script result other than 0 or 1 is state unknown (never a pass)', () => {
  const run = stepText.slice(stepText.indexOf('run: |'));
  assert.match(run, /0\) exit 0 ;;/);
  assert.match(run, /1\) STATE=forward ;;/);
  assert.match(run, /\*\) STATE=unknown ;;/);
});
