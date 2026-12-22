import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { classify, exemption, evaluate, changedFiles, withBaseProduct } from '../check-tests-fail-on-base.mjs';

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
const run = (head, base) => (phase) => (phase === 'head' ? head : base);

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
