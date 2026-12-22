#!/usr/bin/env node
// Test-first gate (rule .claude/rules/tdd-rule.md). A PR that changes product code must carry a
// test that passes with the change and FAILS when only the product files are put back to the base.
// The pass-with-the-change run is the control: without it a broken runner would look like "red".
// Limit: this proves the test depends on the change, not that it was written first.
//
// Usage: node scripts/ci/check-tests-fail-on-base.mjs [--base <ref>] [--body-file <path>]
// Needs a clean working tree. Exemption line in the PR body: `Test-first exempt: <reason, 4+ words>`.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PRODUCT = /^((scraper\/(src|scripts)|packages\/shared\/src|web\/(app|components|lib)|scripts)\/.+\.(ts|tsx|js|mjs|cjs|py)|web\/middleware\.ts)$/;
const TEST_FILE = /(^|\/)(tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(test_[^/]*|conftest)\.py$|\.d\.ts$/;

// Suites that run with no database, server or browser. `root` is the vitest working directory.
export const SUITES = [
  { suite: 'scraper', root: 'scraper', match: /^scraper\/tests\/unit\/.+\.test\.ts$/ },
  { suite: 'web', root: 'web', match: /^web\/tests\/unit\/.+\.test\.tsx?$/ },
  { suite: 'shared', root: 'packages/shared', match: /^packages\/shared\/src\/.+\.test\.ts$/ },
  { suite: 'python', root: '.', match: /^scraper\/scripts\/(.+\/)?test_[^/]+\.py$/ },
  { suite: 'node', root: '.', match: /^scripts\/(.+\/)?tests\/.+\.test\.mjs$/ },
];

export function classify(files) {
  const product = [];
  const tests = [];
  const notRun = [];
  for (const file of files) {
    const hit = SUITES.find((s) => s.match.test(file.path));
    if (hit) {
      if (file.status !== 'D') tests.push({ ...file, suite: hit.suite, root: hit.root });
    } else if (PRODUCT.test(file.path) && !TEST_FILE.test(file.path)) {
      product.push(file);
    } else if (file.status !== 'D' && /\.(test|spec)\.[cm]?[jt]sx?$/.test(file.path)) {
      notRun.push(file.path);
    }
  }
  return { product, tests, notRun };
}

export function exemption(body) {
  const m = /^Test-first exempt:\s*(.+?)\s*$/m.exec(body || '');
  return m && m[1].split(/\s+/).filter((w) => /[a-z]/i.test(w)).length >= 4 ? m[1] : null;
}

export function evaluate({ files, body, runTests }) {
  const { product, tests, notRun } = classify(files);
  if (!product.length) return { ok: true, reason: 'no product code changed' };
  const exempt = exemption(body);
  if (exempt) return { ok: true, reason: `exempt by PR body: ${exempt}` };
  if (!tests.length) {
    const extra = notRun.length ? ` (${notRun.join(', ')} needs a server or database and is not run here)` : '';
    return { ok: false, reason: `product code changed but no runnable test was added or changed${extra}` };
  }
  if (!runTests('head', { product, tests })) return { ok: false, reason: 'the changed tests fail with the change' };
  if (runTests('base', { product, tests })) return { ok: false, reason: 'the changed tests pass without the change, so they do not test it' };
  return { ok: true, reason: 'the changed tests pass with the change and fail without it' };
}

const gitIn = (cwd) => (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 26 });

export function changedFiles(base, cwd = process.cwd()) {
  const out = gitIn(cwd)('diff', '--name-status', '-z', '-M', base, 'HEAD').split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < out.length; ) {
    const status = out[i++][0];
    if (status === 'R' || status === 'C') {
      const from = out[i++];
      files.push({ status, from, path: out[i++] });
    } else files.push({ status, path: out[i++] });
  }
  return files;
}

export function withBaseProduct({ base, product, cwd = process.cwd() }, fn) {
  const git = gitIn(cwd);
  const added = product.filter((f) => f.status !== 'M' && f.status !== 'D' && f.status !== 'T').map((f) => f.path);
  const fromBase = product.flatMap((f) => (f.status === 'R' ? [f.from] : ['M', 'D', 'T'].includes(f.status) ? [f.path] : []));
  const touched = [...added, ...fromBase];
  const dirty = git('status', '--porcelain', '--', ...touched).trim();
  if (dirty) throw new Error(`commit or stash these first, the check rewrites them:\n${dirty}`);
  try {
    for (const p of added) rmSync(join(cwd, p), { force: true });
    if (fromBase.length) git('checkout', '-q', base, '--', ...fromBase);
    return fn();
  } finally {
    const inHead = product.filter((f) => f.status !== 'D').map((f) => f.path);
    const goneInHead = product.flatMap((f) => (f.status === 'D' ? [f.path] : f.status === 'R' ? [f.from] : []));
    if (inHead.length) git('checkout', '-q', 'HEAD', '--', ...inHead);
    if (goneInHead.length) git('rm', '-q', '-f', '--ignore-unmatch', '--', ...goneInHead);
  }
}

// Returns true when every touched suite passes.
function runSuites(tests, cwd) {
  let passed = true;
  for (const { suite, root } of SUITES) {
    const paths = tests.filter((t) => t.suite === suite).map((t) => (root === '.' ? t.path : t.path.slice(root.length + 1)));
    if (!paths.length) continue;
    const [cmd, args] =
      suite === 'python' ? ['python3', ['-m', 'pytest', ...paths, '-q', '-p', 'no:cacheprovider']]
      : suite === 'node' ? [process.execPath, ['--test', ...paths]]
      : ['npx', ['vitest', 'run', ...paths]];
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', EXTRACTOR_MEMORY_CEILING: 'off' };
    delete env.NODE_TEST_CONTEXT;
    // install-order-ok: runs only in the test-first job, after npm ci; the pre-install self-test never calls runSuites
    const r = spawnSync(cmd, args, { // install-order-ok: see the line above cwd: join(cwd, root), env, encoding: 'utf8', maxBuffer: 1 << 26, shell: process.platform === 'win32' });
    const tail = `${r.stdout || ''}${r.stderr || ''}${r.error?.message || ''}`.trim().split('\n').slice(-25).join('\n');
    console.log(`--- ${suite}: exit ${r.status}\n${tail}`);
    if (r.status !== 0) passed = false;
  }
  return passed;
}

function main(argv) {
  const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const cwd = process.cwd();
  const base = gitIn(cwd)('merge-base', arg('--base') || 'origin/main', 'HEAD').trim();
  const body = arg('--body-file') ? readFileSync(arg('--body-file'), 'utf8') : process.env.PR_BODY || '';
  const result = evaluate({
    files: changedFiles(base, cwd),
    body,
    runTests: (phase, { product, tests }) => {
      console.log(`\n=== changed tests ${phase === 'head' ? 'WITH the change' : 'WITHOUT the change (product files at base)'}`);
      return phase === 'head' ? runSuites(tests, cwd) : withBaseProduct({ base, product, cwd }, () => runSuites(tests, cwd));
    },
  });
  console.log(`\ntest-first: ${result.ok ? 'OK' : 'FAIL'}: ${result.reason}`);
  if (!result.ok) console.log('Fix: add a test that fails without your change, or put `Test-first exempt: <reason>` in the PR body.');
  return result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
