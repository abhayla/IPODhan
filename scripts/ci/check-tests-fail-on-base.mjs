#!/usr/bin/env node
// Test-first gate (rule .claude/rules/tdd-rule.md). A PR that changes product code must carry a
// test that passes with the change and FAILS when only the product files are put back to the base.
// The pass-with-the-change run is the control: without it a broken runner would look like "red".
// Limit: this proves the test depends on the change, not that it was written first.
//
// Usage: node scripts/ci/check-tests-fail-on-base.mjs [--base <ref> | --merge-commit] [--body-file <path>]
// Needs a clean working tree. Exemption line in the PR body: `Test-first exempt: <reason, 4+ words>`.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

// A PR may spend this long on one runner call; a hang is never proof of anything.
export const RUN_TIMEOUT_MS = 8 * 60_000;

const ADDED = ['A', 'C', 'R'];
const CHANGED = ['M', 'T'];

// The product list for the second base run: new files stay, changes to existing code are undone.
export const existingOnly = (product) =>
  product.flatMap((f) => (f.status === 'R' ? [{ status: 'D', path: f.from }] : ADDED.includes(f.status) ? [] : [f]));

// `runTests(phase, {product, tests})` returns one {path, status: 'pass'|'fail'|'timeout'|'error'} per test file.
export function evaluate({ files, body, runTests }) {
  const { product, tests, notRun } = classify(files);
  if (!product.length) return { ok: true, reason: 'no product code changed' };
  const exempt = exemption(body);
  if (exempt) return { ok: true, reason: `exempt by PR body: ${exempt}` };
  if (!tests.length) {
    const extra = notRun.length ? ` (${notRun.join(', ')} needs a server or database and is not run here)` : '';
    return { ok: false, reason: `product code changed but no runnable test was added or changed${extra}` };
  }
  const run = (phase, list) => {
    const results = runTests(phase, { product, tests: list });
    return list.map((t) => ({ ...t, result: results.find((r) => r.path === t.path)?.status || 'error' }));
  };
  const named = (list) => list.map((t) => (t.result === 'fail' || t.result === 'pass' ? t.path : `${t.path} (${t.result})`)).join(', ');

  const notGreen = run('head', tests).filter((t) => t.result !== 'pass');
  if (notGreen.length) return { ok: false, reason: `the changed tests fail with the change: ${named(notGreen)}` };

  const base = run('base', tests);
  const red = base.filter((t) => t.result === 'fail');
  const stayedGreen = base.filter((t) => t.result === 'pass').map((t) => t.path);
  const report = { stayedGreen, files: base.map((t) => ({ path: t.path, withoutChange: t.result })) };
  if (!red.length) return { ...report, ok: false, reason: `the changed tests pass without the change, so they do not test it: ${named(base)}` };

  const newNotRed = base.filter((t) => t.status === 'A' && t.result !== 'fail');
  if (newNotRed.length) return { ...report, ok: false, reason: `new test files do not fail without the change: ${named(newNotRed)}` };

  // A test of a new module is red without it (missing module) whatever it asserts. That proves the new
  // file only, so a PR that also edits existing code needs a test that is red with the new files kept.
  if (product.some((f) => ADDED.includes(f.status)) && product.some((f) => CHANGED.includes(f.status))) {
    const kept = run('existing', red);
    if (!kept.some((t) => t.result === 'fail'))
      return { ...report, ok: false, reason: `the tests fail only because the new files are missing; none fails when just the edits to existing code are undone: ${named(kept)}` };
  }
  return { ...report, ok: true, reason: 'the changed tests pass with the change and fail without it' };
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

function runOne(cmd, args, { cwd, env, timeoutMs }) {
  // GNU timeout signals the whole process group, so runner workers die with the runner.
  const group = process.platform === 'linux';
  const argv = group ? ['timeout', ['-k', '5', String(timeoutMs / 1000), cmd, ...args]] : [cmd, args];
  // Runs only after npm ci: the pre-install self-test calls the node suite alone, which needs no install.
  const r = spawnSync(...argv, { cwd, env, encoding: 'utf8', maxBuffer: 1 << 26, timeout: group ? timeoutMs + 15_000 : timeoutMs, shell: process.platform === 'win32' }); // install-order-ok: after npm ci only
  const timedOut = r.error?.code === 'ETIMEDOUT' || (group && (r.status === 124 || r.status === 137));
  const tail = `${r.stdout || ''}${r.stderr || ''}${r.error?.message || ''}`.trim().split('\n').slice(-25).join('\n');
  console.log(`--- exit ${r.status}${timedOut ? ` (timed out after ${timeoutMs / 1000}s)` : ''}\n${tail}`);
  return { status: r.status, timedOut };
}

// One result per test file. vitest reports per file from one run; python and node run file by file.
export function runSuites(tests, cwd, timeoutMs = RUN_TIMEOUT_MS) {
  const results = [];
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', EXTRACTOR_MEMORY_CEILING: 'off' };
  delete env.NODE_TEST_CONTEXT;
  for (const { suite, root } of SUITES) {
    const files = tests.filter((t) => t.suite === suite);
    if (!files.length) continue;
    const local = (t) => (root === '.' ? t.path : t.path.slice(root.length + 1));
    const opts = { cwd: join(cwd, root), env, timeoutMs };
    console.log(`\n--- ${suite}: ${files.map((t) => t.path).join(' ')}`);
    if (suite === 'python' || suite === 'node') {
      for (const t of files) {
        const r = suite === 'python'
          ? runOne('python3', ['-m', 'pytest', local(t), '-q', '-p', 'no:cacheprovider'], opts)
          : runOne(process.execPath, ['--test', local(t)], opts);
        results.push({ path: t.path, status: r.timedOut ? 'timeout' : r.status === 0 ? 'pass' : 'fail' });
      }
      continue;
    }
    const dir = mkdtempSync(join(tmpdir(), 'test-first-'));
    const out = join(dir, 'vitest.json');
    const r = runOne('npx', ['vitest', 'run', ...files.map(local), '--reporter=default', '--reporter=json', `--outputFile.json=${out}`], opts);
    const report = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')).testResults : [];
    for (const t of files) {
      const hit = report.find((x) => x.name.replace(/\\/g, '/').endsWith(`/${t.path}`));
      let status = r.timedOut ? 'timeout' : !hit ? 'error' : hit.status === 'passed' ? 'pass' : 'fail';
      // Exit 1 with every file green (an unhandled error) is not a pass.
      if (status === 'pass' && r.status !== 0 && report.every((x) => x.status === 'passed')) status = 'error';
      results.push({ path: t.path, status });
    }
    rmSync(dir, { recursive: true, force: true });
  }
  return results;
}

// In CI the checkout is the PR's merge commit, whose first parent is exactly the main it was merged
// with. The event's base.sha can be older, and then other PRs' tests would supply the failure.
export function resolveBase({ ref, mergeCommit, cwd = process.cwd() }) {
  const git = gitIn(cwd);
  if (!mergeCommit) return git('merge-base', ref || 'origin/main', 'HEAD').trim();
  const parents = git('rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ').slice(1);
  if (parents.length !== 2) throw new Error(`--merge-commit: HEAD has ${parents.length} parent(s), not a PR merge commit`);
  return parents[0];
}

const PHASES = {
  head: 'changed tests WITH the change',
  base: 'changed tests WITHOUT the change (product files at base)',
  existing: 'changed tests with the new files kept and the edits to existing code undone',
};

function main(argv) {
  const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const cwd = process.cwd();
  const base = resolveBase({ ref: arg('--base'), mergeCommit: argv.includes('--merge-commit'), cwd });
  const body = arg('--body-file') ? readFileSync(arg('--body-file'), 'utf8') : process.env.PR_BODY || '';
  const result = evaluate({
    files: changedFiles(base, cwd),
    body,
    runTests: (phase, { product, tests }) => {
      console.log(`\n=== ${PHASES[phase]}`);
      if (phase === 'head') return runSuites(tests, cwd);
      const undo = phase === 'base' ? product : existingOnly(product);
      return withBaseProduct({ base, product: undo, cwd }, () => runSuites(tests, cwd));
    },
  });
  if (result.files) {
    console.log('\nEach changed test file without the change (fail is what proves it):');
    for (const f of result.files) console.log(`  ${f.withoutChange === 'pass' ? 'STAYED GREEN' : f.withoutChange.toUpperCase()}  ${f.path}`);
  }
  console.log(`\ntest-first: ${result.ok ? 'OK' : 'FAIL'}: ${result.reason}`);
  if (!result.ok) console.log('Fix: add a test that fails without your change, or put `Test-first exempt: <reason>` in the PR body.');
  return result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
