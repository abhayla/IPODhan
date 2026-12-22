import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { classify, exemption, evaluate, changedFiles, withBaseProduct, resolveBase, runSuites, existingOnly } from '../check-tests-fail-on-base.mjs';

const M = (path) => ({ status: 'M', path });

test('classify: product code, runnable tests per suite, and what is ignored', () => {
  const c = classify([
    M('scraper/src/services/a.ts'), M('scraper/scripts/extract_filing.py'), M('web/components/ipo/A.tsx'),
    M('packages/shared/src/utils/s.ts'), M('scripts/audit-prod.mjs'),
    M('web/app/globals.css'), M('docs/x.md'), M('scraper/tests/doc-readers/answers/a.json'), M('web/next.config.js'),
    M('scraper/tests/unit/services/a.test.ts'), M('web/tests/unit/components/A.test.tsx'),
    M('packages/shared/src/utils/s.test.ts'), M('scraper/scripts/test_extract.py'), M('scripts/tests/audit.test.mjs'),
    M('web/tests/integration/x.test.ts'),
    { status: 'D', path: 'web/tests/unit/old.test.ts' },
  ]);
  assert.deepEqual(c.product.map((f) => f.path), [
    'scraper/src/services/a.ts', 'scraper/scripts/extract_filing.py', 'web/components/ipo/A.tsx',
    'packages/shared/src/utils/s.ts', 'scripts/audit-prod.mjs',
  ]);
  assert.deepEqual(c.tests.map((t) => t.suite), ['scraper', 'web', 'shared', 'python', 'node']);
  assert.deepEqual(c.notRun, ['web/tests/integration/x.test.ts']);
});

test('exemption needs a reason of at least four words', () => {
  assert.equal(exemption('x\nTest-first exempt: rename only, no behaviour change\ny'), 'rename only, no behaviour change');
  assert.equal(exemption('Test-first exempt: n/a'), null);
  assert.equal(exemption(''), null);
});

const files = [M('scraper/src/a.ts'), M('scraper/tests/unit/a.test.ts')];
const status = (ok) => (ok ? 'pass' : 'fail');
const run = (head, base) => (phase, { tests }) => tests.map((x) => ({ path: x.path, status: status(phase === 'head' ? head : base) }));

test('evaluate: passes only when the tests pass with the change and fail without it', () => {
  assert.equal(evaluate({ files, body: '', runTests: run(true, false) }).ok, true);
  assert.match(evaluate({ files, body: '', runTests: run(true, true) }).reason, /pass without the change/);
  assert.match(evaluate({ files, body: '', runTests: run(false, false) }).reason, /fail with the change/);
});

test('evaluate: no tests fails; no product code or an exemption passes without running', () => {
  const never = () => assert.fail('must not run');
  assert.match(evaluate({ files: [M('web/lib/a.ts')], body: '', runTests: never }).reason, /no runnable test/);
  assert.equal(evaluate({ files: [M('docs/a.md')], body: '', runTests: never }).ok, true);
  assert.equal(evaluate({ files, body: 'Test-first exempt: comments only in this file', runTests: never }).ok, true);
});

test('withBaseProduct puts changed, added, deleted and renamed product files back to base, then restores', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tfb-'));
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const git = (...a) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: dir, env, encoding: 'utf8' });
  const put = (p, s) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), s); };
  const read = (p) => (existsSync(join(dir, p)) ? readFileSync(join(dir, p), 'utf8') : null);
  git('init', '-q');
  put('web/lib/mod.ts', 'old'); put('web/lib/gone.ts', 'gone'); put('web/lib/was.ts', 'same content kept across the rename\n');
  git('add', '-A'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  put('web/lib/mod.ts', 'new'); put('web/lib/added.ts', 'added');
  git('rm', '-q', 'web/lib/gone.ts'); git('mv', 'web/lib/was.ts', 'web/lib/now.ts');
  git('add', '-A'); git('commit', '-qm', 'head');
  const product = classify(changedFiles(base, dir)).product;
  const state = () => ['mod', 'added', 'gone', 'was', 'now'].map((n) => read(`web/lib/${n}.ts`) !== null && read(`web/lib/${n}.ts`).slice(0, 4));
  const inside = withBaseProduct({ base, product, cwd: dir }, state);
  assert.deepEqual(inside, ['old', false, 'gone', 'same', false]);
  assert.deepEqual(state(), ['new', 'adde', false, false, 'same']);
  assert.equal(git('status', '--porcelain'), '');
});

// --- row E-proc-tdd-gate ---

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'tfb-'));
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const git = (...a) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd: dir, env, encoding: 'utf8' });
  const put = (p, s) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), s); };
  git('init', '-q', '-b', 'main');
  return { dir, git, put };
}

test('base of a merge commit is its first parent, not the older sha the event names', () => {
  const { dir, git, put } = repo();
  put('a', '1'); git('add', '-A'); git('commit', '-qm', 'old base');
  git('checkout', '-qb', 'pr'); put('web/lib/pr.ts', 'pr'); git('add', '-A'); git('commit', '-qm', 'pr');
  git('checkout', '-q', 'main'); put('web/tests/unit/other.test.ts', 'other'); git('add', '-A'); git('commit', '-qm', 'another PR lands');
  const tip = git('rev-parse', 'HEAD').trim();
  assert.throws(() => resolveBase({ mergeCommit: true, cwd: dir }), /not a PR merge commit/);
  git('merge', '-q', '--no-ff', '-m', 'merge', 'pr');
  const base = resolveBase({ mergeCommit: true, cwd: dir });
  assert.equal(base, tip);
  assert.deepEqual(changedFiles(base, dir).map((f) => f.path), ['web/lib/pr.ts']);
});

const byPhase = (table) => (phase, { tests }) => tests.map((x) => ({ path: x.path, status: phase === 'head' ? 'pass' : table[phase]?.[x.path] || 'pass' }));
const A = (path) => ({ status: 'A', path });
const t1 = 'scraper/tests/unit/one.test.ts';
const t2 = 'scraper/tests/unit/two.test.ts';

test('per file: every file that stayed green is reported, and a new one fails the gate', () => {
  const base = { base: { [t1]: 'fail' } };
  const edited = evaluate({ files: [M('scraper/src/a.ts'), M(t1), M(t2)], body: '', runTests: byPhase(base) });
  assert.equal(edited.ok, true);
  assert.deepEqual(edited.stayedGreen, [t2]);
  const added = evaluate({ files: [M('scraper/src/a.ts'), M(t1), A(t2)], body: '', runTests: byPhase(base) });
  assert.equal(added.ok, false);
  assert.match(added.reason, /new test files do not fail without the change: scraper\/tests\/unit\/two/);
});

test('missing module: proof for a PR of new files only, not for edits to existing code', () => {
  const red = { base: { [t1]: 'fail' } };
  const onlyNew = evaluate({ files: [A('scraper/src/new.ts'), A(t1)], body: '', runTests: byPhase(red) });
  assert.equal(onlyNew.ok, true);
  const mixed = [A('scraper/src/new.ts'), M('scraper/src/live.ts'), A(t1)];
  const unwired = evaluate({ files: mixed, body: '', runTests: byPhase(red) });
  assert.match(unwired.reason, /only because the new files are missing/);
  assert.equal(evaluate({ files: mixed, body: '', runTests: byPhase({ ...red, existing: { [t1]: 'fail' } }) }).ok, true);
  assert.deepEqual(existingOnly([A('n'), M('m'), { status: 'R', from: 'o', path: 'r' }]), [M('m'), { status: 'D', path: 'o' }]);
});

test('a hang without the change is not proof', () => {
  const r = evaluate({ files, body: '', runTests: byPhase({ base: { 'scraper/tests/unit/a.test.ts': 'timeout' } }) });
  assert.equal(r.ok, false);
});

test('a test run that hangs is killed at the limit and reported', () => {
  const { dir, put } = repo();
  put('scripts/tests/hang.test.mjs', "import { test } from 'node:test';\ntest('hang', () => new Promise(() => setInterval(() => {}, 1000)));\n");
  put('scripts/tests/ok.test.mjs', "import { test } from 'node:test';\ntest('ok', () => {});\n");
  const started = Date.now();
  const list = ['hang', 'ok'].map((n) => ({ path: `scripts/tests/${n}.test.mjs`, suite: 'node' }));
  assert.deepEqual(runSuites(list, dir, 3000).map((r) => r.status), ['timeout', 'pass']);
  assert.ok(Date.now() - started < 60_000);
});

test('the CI job takes its base from the merge commit and has a time limit', () => {
  const yml = readFileSync(new URL('../../../.github/workflows/pr-gate.yml', import.meta.url), 'utf8');
  const job = yml.slice(yml.indexOf('\n  test-first:') + 1).split(/\n {2}[a-z][\w-]*:\n/)[0];
  assert.match(job, /timeout-minutes: \d+/);
  assert.match(job, /check-tests-fail-on-base\.mjs --merge-commit/);
  assert.doesNotMatch(job, /base\.sha/);
});

test('a new test file that only times out or errors without the change fails the gate', () => {
  for (const status of ['timeout', 'error']) {
    const r = evaluate({ files: [M('scraper/src/a.ts'), M(t1), A(t2)], body: '', runTests: byPhase({ base: { [t1]: 'fail', [t2]: status } }) });
    assert.equal(r.ok, false);
    assert.match(r.reason, /new test files do not fail without the change: scraper\/tests\/unit\/two/);
  }
});
