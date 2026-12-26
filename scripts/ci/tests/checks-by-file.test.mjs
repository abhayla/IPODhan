// Row E-docs-only-checks: the required "Review lines" job picks its checks from the changed files.
// A wrong 'documents' verdict merges code unchecked, so every case here that is not a plain document must read 'all'.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, renameSync, rmSync, symlinkSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { kindOf, kindOfRange, parseRaw } from '../checks-by-file.mjs';
import { clashes } from '../check-od-unique.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const e = (p, status = 'M', oldMode = '100644', newMode = '100644') => ({ path: p, status, oldMode, newMode });
const add = (p) => e(p, 'A', '000000', '100644');

test('plain documents under docs/ are the only documents', () => {
  assert.equal(kindOf([e('docs/design/data-sourcing-pull-model.md'), add('docs/modules/a.txt'), add('docs/x/page.html')]), 'documents');
  for (const p of [
    'CLAUDE.md', 'README.md', '5W-CONTEXT.md', '.claude/rules/a.md', '.claude/skills/a/SKILL.md', '.github/pull_request_template.md',
    'web/README.md', 'scraper/tests/fixtures/a.txt', 'docs/design/rules.json', 'docs/ops/x.json', 'docs/design/check-dod.mjs',
    'docs/design/probes/fixtures/registrars/KFin-website.html', 'docs/reviews/fixtures/a.txt',
    'docs/reviews/failure-classes/a.md', 'docs/reviews/detection-checks/a.md', 'docs/design/ipo-type-population.md',
    'docs/a.MD', 'docsx/a.md', 'docs/a.md.js',
  ]) assert.equal(kindOf([e(p)]), 'all', p);
});

test('one other file, however late in a long list, runs everything', () => {
  const docs = Array.from({ length: 400 }, (_, i) => e(`docs/a${i}.md`));
  assert.equal(kindOf(docs), 'documents');
  assert.equal(kindOf([...docs, e('web/middleware.ts')]), 'all');
});

test('deletions, type changes, symlinks, executables and an empty list run everything', () => {
  assert.equal(kindOf([]), 'all');
  assert.equal(kindOf([e('docs/a.md', 'D', '100644', '000000')]), 'all');
  assert.equal(kindOf([e('docs/a.md', 'T', '100644', '120000')]), 'all');
  assert.equal(kindOf([e('docs/a.md', 'A', '000000', '120000')]), 'all');
  assert.equal(kindOf([e('docs/a.md', 'M', '100644', '100755')]), 'all');
  assert.equal(kindOf([e('docs/a.md', 'A', '000000', '160000')]), 'all');
});

test('a list that cannot be parsed throws, never reads as documents', () => {
  assert.throws(() => parseRaw('garbage\0docs/a.md\0'));
  assert.throws(() => parseRaw(':100644 100644 aaaa bbbb M\0'));
});

function dated(date, fn) {
  process.env.GIT_COMMITTER_DATE = date;
  try { return fn(); } finally { delete process.env.GIT_COMMITTER_DATE; }
}

function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'checks-by-file-'));
  const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
  const put = (p, text) => { mkdirSync(path.join(dir, path.dirname(p)), { recursive: true }); writeFileSync(path.join(dir, p), text); };
  const commit = (m) => { git('add', '-A'); git('commit', '-qm', m); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main');
  put('web/a.ts', 'export const a = 1;\n');
  put('docs/a.md', '# a\n');
  const base = commit('base');
  git('checkout', '-qb', 'pr');
  return { dir, git, put, commit, base };
}

test('real git range: docs-only, then a later push that adds code', () => {
  const r = repo();
  r.put('docs/a.md', '# a\nmore\n');
  const docs = r.commit('docs');
  assert.equal(kindOfRange(r.base, docs, r.dir), 'documents');
  r.put('web/b.ts', 'export const b = 1;\n');
  assert.equal(kindOfRange(r.base, r.commit('code'), r.dir), 'all');
  rmSync(r.dir, { recursive: true, force: true });
});

test('real git range: code renamed into docs, a symlink, an executable, and main moving on', () => {
  const r = repo();
  renameSync(path.join(r.dir, 'web/a.ts'), path.join(r.dir, 'docs/a-code.md'));
  assert.equal(kindOfRange(r.base, r.commit('rename'), r.dir), 'all');
  r.git('reset', '-q', '--hard', r.base);
  symlinkSync('../web/a.ts', path.join(r.dir, 'docs/link.md'));
  assert.equal(kindOfRange(r.base, r.commit('symlink'), r.dir), 'all');
  r.git('reset', '-q', '--hard', r.base);
  chmodSync(path.join(r.dir, 'docs/a.md'), 0o755);
  assert.equal(kindOfRange(r.base, r.commit('exec'), r.dir), 'all');
  r.git('reset', '-q', '--hard', r.base);
  r.put('docs/b.md', 'b\n');
  const head = r.commit('doc');
  r.git('checkout', '-q', 'main');
  r.put('web/c.ts', 'export const c = 1;\n');
  r.commit('main moves');
  assert.equal(kindOfRange('main', head, r.dir), 'documents');
  rmSync(r.dir, { recursive: true, force: true });
});

test('a range that cannot be read runs everything', () => {
  const r = repo();
  assert.equal(kindOfRange(r.base, 'f'.repeat(40), r.dir), 'all');
  assert.equal(kindOfRange(r.base, '--output=x', r.dir), 'all');
  assert.equal(kindOfRange(r.base, r.base, r.dir), 'all');
  rmSync(r.dir, { recursive: true, force: true });
});

test('real git range: two merge bases hide a code revert, so everything runs', () => {
  const r = repo();
  r.put('web/x.ts', 'x\n');
  const side = dated('2030-02-01T00:00:00Z', () => r.commit('pr commit that main later takes'));
  r.git('checkout', '-q', 'main');
  r.put('web/a.ts', 'export const a = 2;\n');
  const mainCode = dated('2030-01-01T00:00:00Z', () => r.commit('main code'));
  r.git('merge', '-q', '--no-ff', '-m', 'group merge', side);
  r.git('checkout', '-q', 'pr');
  r.git('merge', '-q', '--no-ff', '--no-commit', mainCode);
  r.git('checkout', r.base, '--', 'web/a.ts');
  r.commit('merge main, keep old code');
  r.put('docs/n.md', 'n\n');
  assert.equal(kindOfRange('main', r.commit('doc'), r.dir), 'all');
  rmSync(r.dir, { recursive: true, force: true });
});

test('real git range: a document git reads as binary would not be secret-scanned', () => {
  const r = repo();
  r.put('docs/n.md', 'a\u0000b\n');
  assert.equal(kindOfRange(r.base, r.commit('nul'), r.dir), 'all');
  rmSync(r.dir, { recursive: true, force: true });
});

test('the two checks bite on documents: a pasted secret and a taken decision number', () => {
  const r = repo();
  r.put('docs/a.md', `key: AKIA${'ABCDEFGH'.repeat(2)}\n`);
  const head = r.commit('secret');
  const scan = spawnSync(process.execPath, [path.join(root, 'scripts/check-staged-secrets.js'), '--range', `${r.base}...${head}`], { cwd: r.dir, encoding: 'utf8' });
  assert.notEqual(scan.status, 0, scan.stdout + scan.stderr);
  rmSync(r.dir, { recursive: true, force: true });
  const row = (n) => `| OD-${n} | x |\n`;
  assert.deepEqual(clashes({ base: row(1), head: row(1) + row(2), main: row(1) + row(2) }), ['OD-2']);
});

test('wiring: a documents verdict still runs both checks, and only main decides it', () => {
  const gate = readFileSync(path.join(root, '.github/workflows/review-gate.yml'), 'utf8');
  const steps = gate.split(/^      - /m).slice(1);
  const step = (needle) => {
    const found = steps.filter((s) => s.includes(needle));
    assert.equal(found.length, 1, needle);
    return found[0];
  };
  const notDocs = "if: steps.kind.outputs.kind != 'documents'";
  const onlyDocs = "if: steps.kind.outputs.kind == 'documents'";
  assert.match(step('id: kind'), /node scripts\/ci\/checks-by-file\.mjs/);
  for (const needle of ['node scripts/ci/require-review-lines.mjs', 'node scripts/ci/wait-for-pr-checks.mjs', 'node scripts/ci/check-group-merge.mjs']) {
    assert.ok(step(needle).includes(notDocs), needle);
  }
  assert.ok(!step('node scripts/ci/check-od-unique.mjs').includes('if: steps.kind'), 'decision numbers are checked for every PR');
  const docs = step('name: Document checks');
  assert.ok(docs.includes(onlyDocs));
  for (const needle of ['git -c user.name=ci -c user.email=ci@localhost merge --no-commit', 'check-staged-secrets.js --range', 'check-design-consistency.mjs --gate', 'checks-by-file.mjs --merged']) {
    assert.ok(docs.includes(needle), needle);
  }
  assert.ok(!/continue-on-error|\|\| *(true|echo)/.test(docs), 'a document check must be able to fail the job');
});
