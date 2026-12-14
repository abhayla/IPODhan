// Tests for scripts/deploy/is-rollback-or-redeploy.sh: the REAL script, a throwaway git repo and a fake curl first
// on PATH. No environment override of the served sha exists, so none is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const SCRIPT = new URL('../is-rollback-or-redeploy.sh', import.meta.url).pathname;
const sh = (cwd, cmd, env = {}) => spawnSync('bash', ['-c', cmd], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });

function fixture() {
  const repo = mkdtempSync(join(tmpdir(), 'irr-'));
  sh(repo, 'git init -q . && git config user.email t@t && git config user.name t');
  const commit = (m) => { sh(repo, `git commit -q --allow-empty -m ${m}`); return sh(repo, 'git rev-parse HEAD').stdout.trim(); };
  const a = commit('a'); const b = commit('b'); const c = commit('c');
  sh(repo, `git checkout -q -b other ${a}`);
  const x = commit('x'); // unrelated to b and c (branches from a)
  sh(repo, 'git checkout -q -');
  return { repo, a, b, c, x };
}

// fake curl: prints the body (or fails) depending on files in $FAKE
function fakeBin(mode, body = '') {
  const bin = mkdtempSync(join(tmpdir(), 'bin-'));
  mkdirSync(bin, { recursive: true });
  const f = join(bin, 'curl');
  writeFileSync(f, mode === 'fail' ? '#!/usr/bin/env bash\nexit 22\n' : `#!/usr/bin/env bash\ncat <<'EOF_BODY'\n${body}\nEOF_BODY\n`);
  chmodSync(f, 0o755);
  return bin;
}
const run = (repo, bin, ...args) => {
  const r = spawnSync('bash', [SCRIPT, ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  return { code: r.status, out: r.stdout + r.stderr };
};
const served = (sha) => fakeBin('ok', JSON.stringify({ success: true, data: { sha } }));

test('the served sha, an ancestor, and the served sha as 8 hex are exempt (exit 0)', () => {
  const { repo, a, b, c } = fixture();
  assert.equal(run(repo, served(c), c).code, 0);
  assert.equal(run(repo, served(c), b).code, 0);
  assert.equal(run(repo, served(c), a).code, 0);
  const r = run(repo, served(c.slice(0, 8)), b);
  assert.equal(r.code, 0);
  assert.match(r.out, /FINAL_REVIEW_EXEMPT/);
  assert.ok(r.out.includes(c), 'prints the full served sha');
});

test('a descendant and an unrelated commit are forward releases (exit 1)', () => {
  const { repo, a, b, c, x } = fixture();
  assert.equal(run(repo, served(a), c).code, 1);
  assert.equal(run(repo, served(b), c).code, 1);
  const r = run(repo, served(c), x);
  assert.equal(r.code, 1);
  assert.match(r.out, /FINAL_REVIEW_FORWARD/);
});

test('unknown (exit 2): no argument, unreachable, no sha in the body, junk body, served sha not in the clone, sha not in the clone', () => {
  const { repo, c } = fixture();
  assert.equal(run(repo, served(c)).code, 2);
  assert.equal(run(repo, fakeBin('fail'), c).code, 2);
  assert.equal(run(repo, fakeBin('ok', '{"success":true,"data":{}}'), c).code, 2);
  assert.equal(run(repo, fakeBin('ok', 'not json'), c).code, 2);
  assert.equal(run(repo, served('deadbeefdeadbeef'), c).code, 2);
  assert.equal(run(repo, served(c), 'cafebabecafebabecafebabecafebabecafebabe').code, 2);
});

test('an unreadable /api/version is unknown even when a prod-* tag exists (no tag fallback)', () => {
  const { repo, a, c } = fixture();
  sh(repo, `git tag prod-2026-09-07 ${c}`);
  assert.equal(run(repo, fakeBin('fail'), a).code, 2);
});

test('the script has no served-sha override and no tag fallback', async () => {
  const text = (await import('node:fs')).readFileSync(SCRIPT, 'utf8');
  assert.ok(!/git tag|prod-\*/.test(text.replace(/^#.*$/gm, '')), 'tag fallback in code');
  assert.ok(!/SERVED_SHA|PROD_SHA:-|\$\{SERVED:-/.test(text), 'env override of the served sha');
});
