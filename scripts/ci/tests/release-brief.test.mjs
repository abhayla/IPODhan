import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditFinished, auditProdFailures, auditReadingFailures, check, compareFailures, guardLines, isDocPath, isTestPath, renderBrief, reviewGaps, verdict } from '../release-brief.mjs';
import { closedPullsSince, prOfSubject, pullsInRelease, readCommits, releaseShas } from '../release-overlap.mjs';

// The shape of a group merge on main (C37): members are ordinary commits under one merge commit.
function groupRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'brief-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (file, msg) => {
    writeFileSync(join(dir, file), msg);
    git('add', file);
    git('commit', '-qm', msg);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  git('config', 'commit.gpgsign', 'false');
  const prod = commit('base', 'base');
  git('checkout', '-qb', 'member');
  const member = commit('shared.ts', 'fix: member work');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Merge pull request #20 from x/group', 'member');
  commit('later.ts', 'fix: squash (#21)');
  return { dir, prod, member };
}

test('a group merge is one unit that carries its files and its PR number', () => {
  const { dir, prod } = groupRepo();
  const units = readCommits(prod, 'HEAD', dir);
  assert.deepEqual(units.map((u) => [u.pr, u.files]), [[21, ['later.ts']], [20, ['shared.ts']]]);
  assert.equal(prOfSubject('Merge pull request #2220 from abhayla/claude/x'), 2220);
});

test('a group member with no commit of its own on main is still in the release', () => {
  const { dir, prod, member } = groupRepo();
  const pulls = [
    { number: 19, head: { sha: member }, merged_at: null },
    { number: 30, head: { sha: 'f'.repeat(40) }, merged_at: '2026-12-25T00:00:00Z', merge_commit_sha: 'e'.repeat(40) },
  ];
  assert.deepEqual(pullsInRelease(pulls, releaseShas(prod, 'HEAD', dir)).map((p) => p.number), [19]);
});

test('closed PR paging stops at the first page older than production, and refuses a runaway range', async () => {
  const page = (when) => Array.from({ length: 100 }, () => ({ updated_at: when }));
  const got = await closedPullsSince(async (n) => page(n === 1 ? '2026-12-25' : '2026-12-01'), '2026-12-20');
  assert.equal(got.length, 200);
  await assert.rejects(closedPullsSince(async () => page('2026-12-25'), '2026-12-20'), /not credible/);
});

test('verdict: any FAIL or NOT RUN blocks, LISTED does not, and nothing checked is not ready', () => {
  assert.equal(verdict([check('a', 'PASS'), check('b', 'LISTED')]).ready, true);
  assert.deepEqual(verdict([check('a', 'FAIL'), check('b', 'NOT RUN')]).failed, ['a', 'b']);
  assert.equal(verdict([]).ready, false);
});

test('audit:prod failures are read by check name', () => {
  const out = '[PASS] a_ok — fine\n[FAIL] b_seo — 2 collisions\n[FAIL] c_bare\n';
  assert.deepEqual([...auditProdFailures(out)], [['b_seo', '2 collisions'], ['c_bare', '']]);
});

test('audit readings: counts from a real job log, and an unfinished run is not finished', () => {
  const log = [
    '2026-12-25T16:17:40Z   [FAIL] issue_size >= segment floor when a band is present violations: 2',
    '2026-12-25T16:17:41Z   [PASS] something violations: 0',
    '2026-12-25T16:17:42Z  AUDIT_COVERAGE_EXIT=1',
  ].join('\n');
  assert.deepEqual([...auditReadingFailures(log)], [['issue_size >= segment floor when a band is present', 2]]);
  assert.equal(auditFinished(log), false);
  assert.equal(auditFinished(`${log}\n AUDIT_SUBSTANCE_EXIT=0`), true);
});

test('a failure production also has passes; a new or larger one on staging does not', () => {
  const r = compareFailures(new Map([['same', 2], ['bigger', 7], ['new', 1]]), new Map([['same', 3], ['bigger', 6]]), (n) => n);
  assert.deepEqual(r, { worse: ['bigger', 'new'], shared: ['same'] });
});

test('guard log keeps the verdict lines only', () => {
  const log = '2026-12-25T16:24:01Z Against baseline x: 1 NEW\n2026-12-25T16:24:02Z   NEW  closeDate differ | a\n2026-12-25T16:24:03Z fetching\n2026-12-25T16:24:04Z BASELINE FAIL: 1 item';
  assert.deepEqual(guardLines(log), ['Against baseline x: 1 NEW', '  NEW  closeDate differ | a', 'BASELINE FAIL: 1 item']);
});

test('review gaps: a passing gate clears a PR; a bare claim is listed; nothing at all fails', () => {
  const pulls = [1, 2, 3].map((number) => ({ number, head: { sha: 'a'.repeat(40) } }));
  const r = reviewGaps(pulls, new Set([3]), new Map([[1, true], [2, false], [3, false]]));
  assert.deepEqual(r, { none: ['#3: no review line and no passing review gate run'], lineOnly: ['#2 at aaaaaaaaaaaa'] });
});

test('documents and tests are told apart from source', () => {
  assert.equal(isDocPath('docs/design/x.json'), true);
  assert.equal(isTestPath('scraper/scripts/test_cover_block.py'), true);
  assert.equal(isTestPath('web/tests/unit/a.test.ts'), true);
  assert.equal(isTestPath('scraper/src/index.ts'), false);
});

test('the brief opens with GO-READY or the exact failing check; a dry run never says GO-READY', () => {
  const base = { candidate: 'a'.repeat(40), prodSha: 'b', stagingSha: 'c', startedIst: 's', finishedIst: 'f', prLines: [] };
  assert.match(renderBrief({ ...base, checks: [check('x', 'PASS')] }), /\*\*GO-READY\*\*/);
  assert.match(renderBrief({ ...base, checks: [check('x', 'FAIL', ['why'])] }), /\*\*NOT-READY: x\*\*/);
  assert.doesNotMatch(renderBrief({ ...base, readOnly: true, checks: [check('x', 'PASS')] }), /\*\*GO-READY/);
});
