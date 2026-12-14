// Tests for scripts/deploy/final-review-gate.mjs and the step that calls it (OD-200, row E-final-review-input).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { checkFinalReview } from '../final-review-gate.mjs';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const H12 = SHA.slice(0, 12);
// install-order-ok: builtins-only script, resolved from this file's URL
const GATE = new URL('../final-review-gate.mjs', import.meta.url).pathname;
const ok = (...a) => checkFinalReview(...a).ok;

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
  assert.equal(ok(v, SHA, 'unknown', '20'), true);
  assert.equal(ok(v, SHA, 'unknown', '120'), true);
  assert.equal(ok(v, SHA, 'unknown', '19'), false);
  assert.equal(ok(v, SHA, 'unknown', '0'), false);
  for (const w of [undefined, '', '20abc', '-1', '1e9', ' 20', '20.0']) assert.equal(ok(v, SHA, 'unknown', w), false, String(w));
  assert.equal(ok('ROLLBACK@ffffffffffff', SHA, 'unknown', '20'), false);
  assert.equal(ok(v, SHA, 'forward', '500'), false);
});

test('any other spelling of rollback is reserved', () => {
  for (const r of ['rollback', 'Rollback', 'RollBack', 'rOLLBACK']) {
    assert.equal(ok(`${r}@${H12}`, SHA, 'unknown', '50'), false, r);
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
  assert.match(run, /final-review-gate\.mjs "\$FINAL_REVIEW" "\$SHA" "\$STATE"/);
});

test('deploy-linux.yml: any exemption-script result other than 0 or 1 is state unknown (never a pass)', () => {
  const run = stepText.slice(stepText.indexOf('run: |'));
  assert.match(run, /0\) exit 0 ;;/);
  assert.match(run, /1\) STATE=forward ;;/);
  assert.match(run, /\*\) STATE=unknown ;;/);
});
