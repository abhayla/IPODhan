import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cancelledByRevert, findPicks, judgePick, pickedFrom, pickReviewRecord, resolvePicks } from '../release-picks.mjs';
import { assertUnitsListed, readCommits } from '../release-overlap.mjs';
import { codeTests, getWithRetry, knownRedStatus, runNode, verdict, check } from '../release-brief.mjs';

const lines = (a) => `${a.join('\n')}\n`;
const BASE = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'picks-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (file, text, msg) => {
    writeFileSync(join(dir, file), text);
    git('add', file);
    git('commit', '-qm', msg);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  git('config', 'commit.gpgsign', 'false');
  const live = commit('a.ts', lines(BASE), 'base');
  // main moves on with a change the release does not take
  commit('parked.ts', 'parked\n', 'fix: parked (#1)');
  const squash = (branch, file, text, n) => {
    git('checkout', '-qb', branch, 'main');
    const head = commit(file, text, `work ${n}`);
    git('checkout', '-q', 'main');
    git('merge', '-q', '--squash', branch);
    git('commit', '-qm', `fix: change ${n} (#${n})`);
    return { number: n, head: { sha: head }, merge_commit_sha: git('rev-parse', 'HEAD'), merged_at: '2026-12-28T00:00:00Z' };
  };
  const p2 = squash('b2', 'a.ts', lines(['ONE', ...BASE.slice(1)]), 2);
  const p3 = squash('b3', 'c.ts', 'c\n', 3);
  git('checkout', '-qb', 'release', live);
  return { dir, git, commit, live, p2, p3 };
}

test('the last line "(cherry picked from commit X)" names the source; an earlier one in a squash body does not', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  assert.equal(pickedFrom(`s\n\n(cherry picked from commit ${a})\n\n(cherry picked from commit ${b})\n`), b);
  assert.equal(pickedFrom(`s\n\n(cherry picked from commit ${a})\n\nCo-authored-by: x\n`), null);
});

test('a cherry-picked release finds its pull requests by the picked commit', async () => {
  const { dir, git, live, p2, p3 } = repo();
  git('cherry-pick', '-x', p2.merge_commit_sha);
  git('cherry-pick', '-x', p3.merge_commit_sha);
  const units = readCommits(live, 'HEAD', dir);
  const picks = findPicks(units, [], dir);
  assert.equal(picks.length, 2);
  const got = await resolvePicks(units, picks, { pulls: [], closed: [p2], pullsOfCommit: async (sha) => (sha === p3.merge_commit_sha ? [p3] : []) });
  assert.deepEqual(got.pulls.map((p) => p.number).sort(), [2, 3]);
  assert.doesNotThrow(() => assertUnitsListed(got.units.filter((u) => u.pr !== null), got.pulls));
});

test('a pick of a commit no pull request merged is not credited to the number in its subject', async () => {
  const { dir, git, live, p2 } = repo();
  git('cherry-pick', '-x', p2.merge_commit_sha);
  const units = readCommits(live, 'HEAD', dir);
  const got = await resolvePicks(units, findPicks(units, [], dir), { pulls: [], closed: [], pullsOfCommit: async () => [] });
  assert.equal(got.units[0].pr, null);
  assert.equal(got.picks[0].pr, null);
});

test('a clean pick is the reviewed change; a hand-resolved or edited pick names the files', () => {
  const { dir, git, live, p2, p3 } = repo();
  git('cherry-pick', '-x', p2.merge_commit_sha);
  git('cherry-pick', '-x', p3.merge_commit_sha);
  writeFileSync(join(dir, 'c.ts'), 'c\nslipped in\n');
  git('add', 'c.ts');
  git('commit', '-q', '--amend', '--no-edit');
  const [edited, clean] = findPicks(readCommits(live, 'HEAD', dir), [], dir);
  assert.deepEqual(judgePick(clean, p2, { cwd: dir, main: 'main' }), { ok: true, files: [], why: null });
  const bad = judgePick(edited, p3, { cwd: dir, main: 'main' });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.files, ['c.ts']);
});

test('a conflict resolved by hand is flagged', () => {
  const { dir, git, commit, live, p2 } = repo();
  commit('a.ts', lines(['uno', ...BASE.slice(1)]), 'fix: live hotfix (#9)');
  assert.throws(() => git('cherry-pick', '-x', p2.merge_commit_sha));
  writeFileSync(join(dir, 'a.ts'), lines(['ONE', ...BASE.slice(1)]));
  git('add', 'a.ts');
  git('-c', 'core.editor=true', 'cherry-pick', '--continue');
  const [pick] = findPicks(readCommits(live, 'HEAD', dir), [], dir);
  const got = judgePick(pick, p2, { cwd: dir, main: 'main' });
  assert.equal(got.ok, false);
  assert.match(got.why, /by hand/);
  assert.deepEqual(got.files, ['a.ts']);
});

test('a pick of a commit that is not on main is flagged', () => {
  const { dir, git, live, p2 } = repo();
  git('cherry-pick', '-x', p2.head.sha);
  const [pick] = findPicks(readCommits(live, 'HEAD', dir), [], dir);
  assert.match(judgePick(pick, p2, { cwd: dir, main: 'main' }).why, /not on main/);
});

test('an exact revert cancels with what it reverts; an edited one does not', () => {
  const { dir, git, live, p2, p3 } = repo();
  git('cherry-pick', '-x', p2.merge_commit_sha);
  const picked = git('rev-parse', 'HEAD');
  git('cherry-pick', '-x', p3.merge_commit_sha);
  git('revert', '--no-edit', picked);
  const revert = git('rev-parse', 'HEAD');
  assert.deepEqual([...cancelledByRevert(readCommits(live, 'HEAD', dir), dir)].sort(), [picked, revert].sort());
  writeFileSync(join(dir, 'extra.ts'), 'x\n');
  git('add', 'extra.ts');
  git('commit', '-q', '--amend', '--no-edit');
  assert.equal(cancelledByRevert(readCommits(live, 'HEAD', dir), dir).size, 0);
});

test('a differing pick is covered only by a PASS or GO on this candidate that names the PR', () => {
  const candidate = 'c'.repeat(40);
  const rec = (o) => ({ id: '20261229-REL-X-1', stage: 'REL', verdict: 'GO', sha: candidate.slice(0, 12), pr: '2414 (members 2410)', ...o });
  const ask = (records) => pickReviewRecord(records, { pr: 2410, shas: [candidate] });
  assert.equal(ask([rec()]).id, '20261229-REL-X-1');
  assert.equal(ask([rec({ sha: 'd'.repeat(12) })]), null);
  assert.equal(ask([rec({ pr: '2401' })]), null);
  assert.equal(ask([rec({ verdict: 'NO-GO' })]), null);
  assert.equal(ask([rec(), rec({ id: '20261229-REL-X-2', verdict: 'NO-GO' })]), null);
});

test('a missing input is named as missing, not as a fault, and still means no go', () => {
  const got = codeTests({ out: mkdtempSync(join(tmpdir(), 'o-')) }, { prodSha: 'p', candidate: 'c', knownRed: [] });
  assert.equal(got.status, 'INPUT MISSING');
  assert.ok(got.lines.some((l) => l.includes('--tests-prod')) && got.lines.some((l) => l.includes('--tests-candidate')));
  assert.equal(verdict([check('a', 'PASS'), got]).ready, false);
  assert.equal(knownRedStatus(false, { knownRedGiven: false }), 'INPUT MISSING');
  assert.equal(knownRedStatus(false, { knownRedGiven: true }), 'FAIL');
  assert.equal(knownRedStatus(false, { knownRedGiven: false, worse: 1 }), 'FAIL');
});

test('a child check does not block the process, so dropped connections are seen', async () => {
  let ticks = 0;
  const timer = setInterval(() => (ticks += 1), 20);
  const dir = mkdtempSync(join(tmpdir(), 'n-'));
  writeFileSync(join(dir, 's.mjs'), 'setTimeout(() => { console.log("done"); process.exit(3); }, 400);');
  const got = await runNode(join(dir, 's.mjs'));
  clearInterval(timer);
  assert.equal(got.code, 3);
  assert.match(got.out, /done/);
  assert.ok(ticks > 3, `${ticks} timer ticks`);
});

test('a read is tried again once when the connection dropped, a write never', async () => {
  const dropped = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'EPIPE' } });
  let calls = 0;
  const once = async () => {
    calls += 1;
    if (calls === 1) throw dropped();
    return 'ok';
  };
  assert.equal(await getWithRetry('u', {}, once), 'ok');
  calls = 0;
  await assert.rejects(getWithRetry('u', { method: 'POST' }, once), /fetch failed/);
  assert.equal(calls, 1);
});

test('a hand commit that borrows a picked pull request number has no pull request', async () => {
  const { dir, git, commit, live, p2 } = repo();
  git('cherry-pick', '-x', p2.merge_commit_sha);
  const hand = commit('extra.ts', 'unreviewed\n', 'fix: adjust for the release (#2)');
  const units = readCommits(live, 'HEAD', dir);
  const got = await resolvePicks(units, findPicks(units, [], dir), { pulls: [], closed: [p2], pullsOfCommit: async () => [] });
  assert.deepEqual(got.units.map((u) => [u.sha === hand, u.pr]), [[true, null], [false, 2]]);
});

test('a later round of one review series does not hide a refusal in the other', () => {
  const candidate = 'c'.repeat(40);
  const rec = (id, stage, verdict) => ({ id, stage, verdict, sha: candidate, pr: '2410' });
  const records = [rec('20261229-R-X-3', 'R', 'PASS'), rec('20261229-REL-X-1', 'REL', 'NO-GO')];
  assert.equal(pickReviewRecord(records, { pr: 2410, shas: [candidate] }), null);
});
