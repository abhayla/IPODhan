// Row E-checks-by-area: PR Gate runs the checks the changed files need. A wrong "skip" merges untested code, so
// anything unclear must run everything. Node builtins only (runs before npm ci).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { areaOf, planFor, planForRange, DEPLOY_TESTS_READ } from '../checks-by-file.mjs';
import { crossTreeTests } from '../run-cross-tree-tests.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const e = (p, status = 'M', oldMode = '100644', newMode = '100644') => ({ path: p, status, oldMode, newMode });
const flags = (...paths) => {
  const { all, web, reader, deploy } = planFor(paths.map((p) => e(p)));
  return { all, web, reader, deploy };
};
const EVERYTHING = { all: true, web: true, reader: true, deploy: true };
const WEB_ONLY = { all: false, web: true, reader: false, deploy: false };
const READER_ONLY = { all: false, web: false, reader: true, deploy: false };

test('one change per area', () => {
  for (const p of ['web/app/page.tsx', 'web/components/a.tsx', 'web/tests/unit/a.test.ts', 'web/middleware.ts'])
    assert.deepEqual(flags(p), WEB_ONLY, p);
  for (const p of ['scraper/src/services/filing-persister.ts', 'scraper/scripts/extract_filing.py', 'scraper/tests/unit/a.test.ts'])
    assert.deepEqual(flags(p), READER_ONLY, p);
  for (const p of [
    'packages/shared/src/db/schema.ts', 'web/lib/cache/cache-keys.ts', 'web/drizzle/migrations/0001.sql', 'database/a.sql',
    'scraper/config/field-manifest.json', 'scraper/src/config/feature-flags.ts', 'scraper/src/services/extractor-version-floors.ts',
    'package.json', 'package-lock.json', 'web/package.json', 'web/next.config.mjs', 'scraper/vitest.config.ts',
    'scraper/scripts/requirements-constraints.txt', 'config/a.json', '.github/workflows/pr-gate.yml', 'scripts/ci/checks-by-file.mjs',
    '.claude/rules/a.md', 'web/scripts/a.ts', 'docs/design/rules.json',
  ]) assert.deepEqual(flags(p), EVERYTHING, p);
});

test('a record beside code adds nothing, alone it runs everything', () => {
  const record = 'docs/reviews/failure-classes/a.json';
  assert.deepEqual(flags('scraper/src/a.ts', record, 'config/fixture-provenance-baseline.json'), READER_ONLY);
  assert.deepEqual(flags(record), EVERYTHING);
});

test('a mixed change runs the union, and documents beside code add nothing', () => {
  assert.deepEqual(flags('web/app/page.tsx', 'scraper/src/a.ts'), { all: false, web: true, reader: true, deploy: false });
  assert.deepEqual(flags('web/app/page.tsx', 'docs/ops/a.md'), WEB_ONLY);
  assert.deepEqual(flags('web/app/page.tsx', 'web/lib/a.ts'), EVERYTHING);
  assert.deepEqual(flags('docs/ops/a.md'), EVERYTHING);
});

test('a scraper file the deploy script tests read also runs them', () => {
  assert.deepEqual(flags('scraper/src/index.ts'), { ...READER_ONLY, deploy: true });
});

test('an unmapped file, an empty list, a symlink and a release group run everything', () => {
  const plan = planFor([e('web/app/page.tsx'), e('newtool/a.ts')]);
  assert.equal(plan.all, true);
  assert.deepEqual(plan.unmapped, ['newtool/a.ts']);
  assert.equal(areaOf(e('web/newdir/a.ts')), 'unmapped');
  assert.equal(planFor([]).all, true);
  assert.equal(planFor([e('web/app/link', 'A', '000000', '120000')]).all, true);
  assert.equal(planFor([e('web/app/page.tsx')], { everything: 'a release group (Group members)' }).all, true);
});

function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'checks-by-area-'));
  const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
  const put = (p, text) => { mkdirSync(path.join(dir, path.dirname(p)), { recursive: true }); writeFileSync(path.join(dir, p), text); };
  const commit = (m) => { git('add', '-A'); git('commit', '-qm', m); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main');
  put('web/app/a.ts', 'export const a = 1;\n');
  put('scraper/src/b.ts', 'export const b = 2;\n');
  const base = commit('base');
  git('checkout', '-q', '-b', 'pr');
  return { dir, git, put, commit, base };
}

test('a rename counts both paths, and a delete counts its path (real git)', () => {
  const r = repo();
  try {
    mkdirSync(path.join(r.dir, 'web/app'), { recursive: true });
    renameSync(path.join(r.dir, 'scraper/src/b.ts'), path.join(r.dir, 'web/app/b.ts'));
    const moved = r.commit('move');
    const plan = planForRange(r.base, moved, {}, r.dir);
    assert.deepEqual([plan.web, plan.reader, plan.all], [true, true, false]);
    rmSync(path.join(r.dir, 'web/app/b.ts'));
    r.git('checkout', '-q', '-B', 'del', r.base);
    rmSync(path.join(r.dir, 'scraper/src/b.ts'));
    const deleted = r.commit('delete');
    const del = planForRange(r.base, deleted, {}, r.dir);
    assert.deepEqual([del.web, del.reader], [false, true]);
    assert.equal(planForRange(r.base, 'not-a-sha', {}, r.dir).all, true);
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
  }
});

test('the command line prints the four answers, and fails on an unmapped file', () => {
  const r = repo();
  try {
    r.put('newtool/a.ts', 'x\n');
    const head = r.commit('new tool');
    const run = spawnSync(process.execPath, [path.join(root, 'scripts/ci/checks-by-file.mjs'), '--areas'], {
      cwd: r.dir, encoding: 'utf8', env: { ...process.env, BASE: r.base, HEAD_SHA: head, EVERYTHING: '' },
    });
    assert.equal(run.status, 1);
    assert.equal(run.stdout, 'all=true\nweb=true\nreader=true\ndeploy=true\n');
    assert.match(run.stderr, /Not on the map.*newtool\/a\.ts/);
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
  }
});

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0').filter(Boolean);

test('every tracked file is on the map', () => {
  assert.deepEqual(tracked.filter((p) => areaOf(e(p)) === 'unmapped'), []);
});

// The map is only right while the two trees meet where it says they do. These read the real imports.
test('whatever the website imports from the scraper, and the scraper from the website, runs everything', () => {
  const IMPORT = /(?:from\s+|import\(\s*|require\(\s*|^import\s+)['"]((?:\.\.?\/|@web\/)[^'"]*)['"]/gm;
  const crossings = [];
  for (const file of tracked) {
    const from = /^web\/(?!tests\/)/.test(file) ? 'web' : /^scraper\/src\//.test(file) ? 'scraper' : null;
    if (!from || !/\.(ts|tsx|mjs|js)$/.test(file) || /\.test\./.test(file)) continue;
    for (const [, spec] of readFileSync(path.join(root, file), 'utf8').matchAll(IMPORT)) {
      const target = spec.startsWith('@web/') ? `web/${spec.slice(5)}` : path.posix.join(path.posix.dirname(file), spec);
      const other = from === 'web' ? 'scraper/' : 'web/';
      if (!target.startsWith(other)) continue;
      const stem = target.replace(/\.js$/, '');
      const real = ['', '.ts', '.tsx', '/index.ts'].map((x) => stem + x).find((c) => tracked.includes(c)) ?? target;
      crossings.push(real);
    }
  }
  assert.ok(crossings.length >= 5, `only ${crossings.length} crossings found; the scan is broken`);
  assert.deepEqual([...new Set(crossings.filter((p) => areaOf(e(p)) !== 'shared'))], []);
});

test('every file a deploy script test reads from the scraper is covered', () => {
  const gate = readFileSync(path.join(root, '.github/workflows/pr-gate.yml'), 'utf8');
  const job = gate.slice(gate.indexOf('\n  deploy-script-tests:'), gate.indexOf('\n  detection-change-gate:'));
  const suites = [...new Set(job.match(/scripts\/[A-Za-z0-9_./-]+\.(sh|mjs)/g))].filter((p) => existsSync(path.join(root, p)));
  assert.ok(suites.length > 10, 'the deploy job was not read');
  const read = suites.flatMap((s) => [...readFileSync(path.join(root, s), 'utf8')
    .matchAll(/\$\{?(?:REPO_ROOT|SCRIPT_DIR\}?\/\.\.\/\.\.)\}?\/(scraper\/[A-Za-z0-9_./-]+\.[a-z]+)/g)].map((m) => m[1]))
    .filter((p) => tracked.includes(p));
  assert.ok(read.length >= 3, `only ${read.length} reads found; the scan is broken`);
  assert.deepEqual(read.filter((p) => areaOf(e(p)) !== 'shared' && !DEPLOY_TESTS_READ.test(p)), []);
});

test('the cross-tree runner finds tests on both sides', () => {
  assert.ok(crossTreeTests('scraper', root).includes('tests/unit/config/price-band-single-scheme.test.ts'));
  assert.ok(crossTreeTests('web', root).includes('tests/unit/lib/scraper-write-block-sites.test.ts'));
  // Tests that read documents run even when their suite is skipped.
  assert.ok(crossTreeTests('scraper', root).includes('tests/unit/scrapers/bse-api-scraper.test.ts'));
  assert.ok(crossTreeTests('scraper', root).includes('tests/unit/config/field-manifest-na-matches-spec-1-11.test.ts'));
});
