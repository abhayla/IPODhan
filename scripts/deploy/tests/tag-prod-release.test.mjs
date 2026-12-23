// Tests for scripts/deploy/tag-prod-release.sh: the REAL script, a throwaway repo and a local bare "origin".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const SCRIPT = new URL('../tag-prod-release.sh', import.meta.url).pathname;
const sh = (cwd, cmd) => spawnSync('bash', ['-c', cmd], { cwd, encoding: 'utf8' });

function fixture() {
  const origin = mkdtempSync(join(tmpdir(), 'tpr-origin-'));
  sh(origin, 'git init -q --bare .');
  const repo = mkdtempSync(join(tmpdir(), 'tpr-'));
  sh(repo, `git init -q . && git config user.email t@t && git config user.name t && git remote add origin ${origin}`);
  const commit = (m) => { sh(repo, `git commit -q --allow-empty -m ${m}`); return sh(repo, 'git rev-parse HEAD').stdout.trim(); };
  process.env.GIT_COMMITTER_DATE = '2026-09-07T10:00:00+05:30';
  const a = commit('a'); delete process.env.GIT_COMMITTER_DATE; const b = commit('b');
  sh(repo, 'git tag prod-2026-09-07 ' + a); // the stale lightweight tag from the Windows era
  return { origin, repo, a, b };
}
const run = (repo, ...args) => {
  const r = spawnSync('bash', [SCRIPT, ...args], { cwd: repo, encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
};

test('creates an annotated prod-<IST date>-<sha12> tag that becomes the newest prod-* tag', () => {
  const { repo, b } = fixture();
  const r = run(repo, b);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`TAG_PROD_OK prod-\\d{4}-\\d{2}-\\d{2}-${b.slice(0, 12)}`));
  assert.equal(sh(repo, `git cat-file -t refs/tags/$(git tag --list 'prod-*-${b.slice(0, 12)}')`).stdout.trim(), 'tag');
  const newest = sh(repo, "git tag --sort=-creatordate --list 'prod-*' | head -n1").stdout.trim();
  assert.ok(newest.endsWith(b.slice(0, 12)), `newest tag was ${newest}`);
});

test('a sha that already carries a prod-* tag keeps it (no duplicate tag)', () => {
  const { repo, a, b } = fixture();
  run(repo, b);
  const r = run(repo, a.slice(0, 10)); // a already carries the stale prod-2026-09-07 tag: kept, exit 0
  assert.equal(r.code, 0);
  assert.match(r.out, /TAG_PROD_EXISTS prod-2026-09-07/);
});

test('idempotent: a second run for the same sha creates nothing', () => {
  const { repo, b } = fixture();
  run(repo, b);
  const n1 = sh(repo, "git tag --list 'prod-*' | wc -l").stdout.trim();
  const r = run(repo, b);
  assert.equal(r.code, 0);
  assert.match(r.out, /TAG_PROD_EXISTS/);
  assert.equal(sh(repo, "git tag --list 'prod-*' | wc -l").stdout.trim(), n1);
});

test('--push publishes the tag to origin', () => {
  const { origin, repo, b } = fixture();
  const r = run(repo, b, '--push');
  assert.equal(r.code, 0, r.out);
  assert.match(sh(origin, "git tag --list 'prod-*'").stdout, new RegExp(b.slice(0, 12)));
});

test('a push failure is a failure (exit 1), not a silent success', () => {
  const { repo, b } = fixture();
  sh(repo, 'git remote set-url origin /nonexistent/path');
  const r = run(repo, b, '--push');
  assert.equal(r.code, 1);
  assert.match(r.out, /TAG_PROD_FAIL/);
});

test('bad input fails closed: no sha, unknown sha', () => {
  const { repo } = fixture();
  assert.equal(run(repo).code, 1);
  assert.equal(run(repo, 'deadbeefdeadbeef').code, 1);
});
