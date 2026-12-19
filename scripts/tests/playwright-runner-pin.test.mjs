// Guard for the 18 Dec 2026 flake: `ubuntu-latest` rolled onto Ubuntu 26.04 runner by runner, and Playwright's
// `install --with-deps` refuses that OS ("does not support chromium on ubuntu26.04-x64"). The same commit then passed
// or failed depending on which image the job landed on. Any workflow that installs Playwright browsers must therefore
// pin its Linux runner instead of following `ubuntu-latest`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKFLOWS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.github', 'workflows');

export function floatingRunners(text) {
  if (!/playwright install/.test(text)) return [];
  return text.split('\n')
    .map((line, i) => ({ line: line.replace(/#.*$/, ''), n: i + 1 }))
    .filter(({ line }) => /ubuntu-latest/.test(line))
    .map(({ n }) => n);
}

test('a workflow that installs Playwright browsers never uses ubuntu-latest', () => {
  const offenders = readdirSync(WORKFLOWS)
    .filter((f) => /\.ya?ml$/.test(f))
    .flatMap((f) => floatingRunners(readFileSync(path.join(WORKFLOWS, f), 'utf8')).map((n) => `${f}:${n}`));
  assert.deepEqual(offenders, [], 'pin these to ubuntu-24.04 (Playwright does not support the 26.04 image behind ubuntu-latest)');
});

test('the check catches a floating runner and ignores a file without a browser install', () => {
  assert.deepEqual(floatingRunners('jobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx playwright install --with-deps\n'), [3]);
  assert.deepEqual(floatingRunners('jobs:\n  a:\n    runs-on: ubuntu-latest\n'), []);
  assert.deepEqual(floatingRunners('runs-on: ubuntu-24.04  # not ubuntu-latest\n- run: npx playwright install\n'), []);
});
