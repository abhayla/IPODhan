import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanShell, check, MISSING_ON_RUNNER } from '../ci/check-self-hosted-binaries.mjs';

function repo(workflow, scripts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'shb-'));
  mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(root, '.github', 'workflows', 'w.yml'), workflow);
  for (const [p, body] of Object.entries(scripts)) {
    mkdirSync(join(root, p, '..'), { recursive: true });
    writeFileSync(join(root, p), body);
  }
  return root;
}

const job = (runsOn, run) => `name: t
on: workflow_dispatch
jobs:
  j:
    runs-on: ${runsOn}
    steps:
      - name: s
        run: |
${run.split('\n').map((l) => `          ${l}`).join('\n')}
`;

test('the 14 Dec 2026 refusal: gh api in a self-hosted step fails', () => {
  const root = repo(job('[self-hosted, linux, ipodhan]', 'gh api "repos/x/y/actions/runs" > out.json'));
  const { problems } = check(root);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /calls `gh`/);
});

test('the same step on a GitHub-hosted runner passes', () => {
  assert.deepEqual(check(repo(job('ubuntu-24.04', 'gh api repos/x/y')) ).problems, []);
});

test('pipes, subshells, command substitution and control keywords are command positions', () => {
  for (const l of ['echo {} | jq .a', 'X="$(jq -r .a f)"', 'if gh auth status; then :; fi', 'a && unzip x.zip', 'python x.py', 'tsx run.ts']) {
    assert.equal(scanShell(l, 't').length, 1, l);
  }
});

test('guards, quoted mentions, comments, heredoc bodies, python3 and npx tsx are not violations', () => {
  const ok = [
    'command -v gh > /dev/null || echo no gh',
    'echo "gh is missing"',
    '# gh api would fail here',
    'python3 -I x.py',
    'npx tsx scripts/a.ts',
    "cat <<'EOF'\ngh api x\nEOF",
  ];
  for (const l of ok) assert.deepEqual(scanShell(l, 't'), [], l);
});

test('a waiver needs a reason', () => {
  assert.deepEqual(scanShell('gh api x # runner-tool-ok: guarded by a PATH check above', 't'), []);
  assert.equal(scanShell('gh api x # runner-tool-ok:', 't').length, 1);
});

test('a script called from a self-hosted step is followed, and one it calls too', () => {
  const root = repo(job('[self-hosted]', 'bash scripts/deploy/a.sh'), {
    'scripts/deploy/a.sh': 'echo hi\nbash scripts/deploy/b.sh\n',
    'scripts/deploy/b.sh': 'jq . x.json\n',
  });
  const { problems } = check(root);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /scripts\/deploy\/b\.sh:1/);
});

test('the list matches the runner probe of 14 Dec 2026', () => {
  assert.deepEqual([...MISSING_ON_RUNNER].sort(), ['gh', 'jq', 'python', 'tsx', 'unzip', 'yq', 'zip']);
});

test('the REAL repository workflows pass', () => {
  assert.deepEqual(check(process.cwd()).problems, []);
});
