import test from 'node:test';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, codeTests, auditBroken, auditProdFailures, auditReadings, failureSize, check, compareFailures, guardLines, isDocPath, runMatches, isTestPath, renderBrief, overlapLines, reviewGaps, verdict, stageRefusal, judgeCi, judgeLiveValues, queueBusy, preflightCheck, completeRefusal, finishChecks, slotRun, judgeSaved, needsFreshPreflight, auditProd, valuesCheck, judgeDataRun, dataRunCheck, RESULT_LIMIT, fetchResult, packResult, unpackResult } from '../release-brief.mjs';
import { exportProblem, readReviews, staleExportWarning } from '../release-reviews.mjs';
import { assertUnitsListed, attributeFiles, closedPullsSince, releaseSinceIso, prOfSubject, pullsInRelease, overlaps, readCommits, releaseShas, isReverted } from '../release-overlap.mjs';
import { judgeTests } from '../release-d178.mjs';
import { judgeLiveState } from '../release-state.mjs';
import { timedGet } from '../../lib/timed-get.mjs';
import { createServer } from 'node:http';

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

test('audit readings: each audit has its own exit code and counts, and an unfinished one is null', () => {
  const log = [
    '2026-12-25T16:17:40Z   [FAIL] issue_size >= segment floor when a band is present violations: 2',
    '2026-12-25T16:17:41Z    [FAIL] g_provenance_lineage (db=ipodhan) \u2014 current 9 > baseline 6',
    '2026-12-25T16:17:42Z  AUDIT_COVERAGE_EXIT=1',
    '2026-12-25T16:17:43Z   [FAIL] lot x cap within the range violations: 4',
  ].join('\n');
  const open = auditReadings(log);
  assert.equal(open.coverage.code, 1);
  assert.equal(open.coverage.failures.get('issue_size >= segment floor when a band is present'), 2);
  assert.ok([...open.coverage.failures.keys()].every((k) => !k.includes('db=')));
  assert.equal(open.substance, null);
  const done = auditReadings(`${log}\n AUDIT_SUBSTANCE_EXIT=1`);
  assert.equal(done.substance.failures.get('lot x cap within the range'), 4);
});

test('a crashed audit is never a pass', () => {
  const crashed = auditReadings('boom\n AUDIT_COVERAGE_EXIT=1\n AUDIT_SUBSTANCE_EXIT=2');
  assert.match(auditBroken(crashed.coverage.code, crashed.coverage.failures), /exit 1 with 0/);
  assert.match(auditBroken(crashed.substance.code, crashed.substance.failures), /exit 2/);
  assert.equal(auditBroken(0, new Map()), null);
  assert.equal(auditBroken(1, new Map([['a', 1]])), null);
});

test('a failure that grew in its detail text counts as worse', () => {
  const r = compareFailures(new Map([['rows', '90 row(s) wrong']]), new Map([['rows', '3 row(s) wrong']]), failureSize);
  assert.deepEqual(r.worse, ['rows']);
});

test('PR paging starts where the two lines parted, and a unit missing from the list stops the brief', () => {
  const { dir, prod } = groupRepo();
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: '2030-01-01T00:00:00Z' } });
  git('checkout', '-qb', 'release', prod);
  git('commit', '-qm', 'fix: only on the release branch', '--allow-empty');
  assert.ok(releaseSinceIso('release', 'main', dir) < '2030');
  assert.throws(() => assertUnitsListed([{ pr: 20 }, { pr: 21 }], [{ number: 20 }]), /#21/);
});

test('a failure production also has passes; a new or larger one on staging does not', () => {
  const r = compareFailures(new Map([['same', 2], ['bigger', 7], ['new', 1]]), new Map([['same', 3], ['bigger', 6]]), (n) => n);
  assert.deepEqual(r, { worse: ['bigger', 'new'], shared: ['same'] });
});

test('guard log keeps the verdict lines only', () => {
  const log = '2026-12-25T16:24:01Z Against baseline x: 1 NEW\n2026-12-25T16:24:02Z   NEW  closeDate differ | a\n2026-12-25T16:24:03Z fetching\n2026-12-25T16:24:04Z BASELINE FAIL: 1 item';
  assert.deepEqual(guardLines(log), ['Against baseline x: 1 NEW', '  NEW  closeDate differ | a', 'BASELINE FAIL: 1 item']);
});

// The three shapes the coordinator named (26 Dec): a PASS line in a PR body never counts alone.
const rec = (id, pr, sha, verdict = 'PASS', stage = 'R', updatedAt = '2026-12-26T08:00:00Z') => ({ id, pr, sha, verdict, stage, updatedAt });
const sha = (c) => c.repeat(40);
const pr = (number, head, body = `Review tier: 1\nReview: PASS @ ${head.slice(0, 12)}`) => ({ number, head: { sha: head }, body });

test('#2255: a PASS line and a passing gate run, but no record, is a change without a review', () => {
  const records = [rec('REL', '2255, 2261', sha('a'), 'PENDING', 'REL'), rec('M', 2255, sha('a'), 'PASS', 'M')];
  const got = reviewGaps([pr(2255, sha('a'))], records, new Map([[2255, true]]), () => true);
  assert.deepEqual(got, [`#2255: no review record at head ${'a'.repeat(12)}`]);
});

test('#2270: a cited head that no record reviewed is refused, and the record that exists is named', () => {
  const records = [rec('R-2270-2', 2270, sha('b'))];
  const got = reviewGaps([pr(2270, sha('c'))], records, new Map([[2270, true]]), () => false);
  assert.deepEqual(got, [`#2270: no review record at head ${'c'.repeat(12)} (latest for this PR: PASS R-2270-2 at ${'b'.repeat(12)})`]);
});

test("a group record covers the members the group PR lists, when its commit holds the member's head", () => {
  const group = pr(2261, sha('d'), 'Group members: #2248, #2200');
  const pulls = [group, pr(2200, sha('e')), pr(2999, sha('f'))];
  const records = [rec('20261225-R-PR2261-4', 2261, sha('d').slice(0, 12))];
  const holds = (head, at) => head === sha('e') && sha('d').startsWith(at);
  assert.deepEqual(reviewGaps(pulls, records, new Map(), holds), [`#2999: no review record at head ${'f'.repeat(12)}`]);
  assert.equal(reviewGaps(pulls, records, new Map(), () => false).length, 2);
  // The group PR itself need not be among the ones judged.
  assert.deepEqual(reviewGaps([pr(2200, sha('e'))], records, new Map(), holds, pulls), []);
  // A record may also name the members itself ("2345, 2344").
  assert.deepEqual(reviewGaps([pr(2200, sha('e'))], [rec('g', '2345, 2200', sha('d'))], new Map(), () => true), []);
});

test('a newer BLOCK on the head beats an older PASS; an exempt or script-only PR needs its gate run', () => {
  // The PASS was edited after the BLOCK: the review's own round decides, not the edit time.
  const records = [rec('20261226-R-7-1', 7, sha('a'), 'PASS', 'R', '2026-12-26T10:00:00Z'), rec('20261226-R-7-2', 7, sha('a'), 'BLOCK')];
  assert.match(reviewGaps([pr(7, sha('a'))], records, new Map(), () => true)[0], /#7: BLOCK 20261226-R-7-2/);
  const script = pr(8, sha('b'), 'Review tier: 2\nReview: SCRIPT @ bbbbbbbbbbbb');
  const exempt = pr(9, sha('c'), 'Review tier: exempt');
  const mention = pr(10, sha('d'), 'Review tier: 1\nIt was Review tier: exempt before.');
  assert.equal(reviewGaps([mention], [], new Map([[10, true]]), () => true).length, 1);
  assert.deepEqual(reviewGaps([script, exempt], [], new Map([[8, true], [9, true]]), () => true), []);
  assert.equal(reviewGaps([script, exempt], [], new Map(), () => true).length, 2);
});

test('the export of records is refused when absent or old, and read from db_query lines', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'brief-')), 'reviews.txt');
  writeFileSync(file, `${JSON.stringify({ notice: 'n', id: 'x', updatedAt: '2026-12-26T08:00:00Z', data: { pr: 1, sha: sha('a'), verdict: 'PASS', stage: 'R' } })}\n`);
  const records = readReviews([file]);
  assert.equal(records[0].id, 'x');
  assert.equal(exportProblem(records, Date.parse('2026-12-26T20:00:00Z')), null);
  assert.match(exportProblem(records, Date.parse('2026-12-28T20:00:00Z')), /old: export/);
  assert.match(exportProblem(readReviews([])), /no review records/);
});

test('every overlapping file is named, documents and tests too', () => {
  const lines = overlapLines([{ file: 'docs/a.md', prs: [1, 2] }, { file: 'src/b.ts', prs: [1, 2] }, { file: 'scripts/tests/c.test.mjs', prs: [1, 2] }]);
  assert.deepEqual(lines.slice(1), ['src/b.ts: #1 #2', 'docs/a.md (document): #1 #2', 'scripts/tests/c.test.mjs (test): #1 #2']);
});

test('W9: the duplicate identity count is its group count', () => {
  const log = (n) => `  [FAIL] g_duplicate_identity (HARD, MUST be 0): ${n} group(s), 18 row(s)\n AUDIT_COVERAGE_EXIT=1\n AUDIT_SUBSTANCE_EXIT=0`;
  const got = compareFailures(auditReadings(log(9)).coverage.failures, auditReadings(log(1)).coverage.failures, failureSize);
  assert.deepEqual(got.worse, ['g_duplicate_identity']);
});

test('W8, W10: a release folder names a short sha of any length, and a production audit names production', () => {
  const candidate = `875bc3eee${'0'.repeat(31)}`;
  assert.equal(runMatches('slot=staging release=/r/20261224-133638-875bc3eee expected_db=x', { slot: 'staging', candidate }), true);
  const prod = 'slot=prod release=/r/20261225-101437-4c6c5ee45 expected_db=ipodhan';
  assert.equal(runMatches(prod, { slot: 'prod', candidate, prodSha: `4c6c5ee45${'1'.repeat(31)}` }), true);
  assert.equal(runMatches(prod, { slot: 'prod', candidate, prodSha: candidate }), false);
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
  assert.match(renderBrief({ ...base, shadow: true, checks: [check('x', 'PASS')] }), /\*\*SHADOW \(deploys nothing, not the release verdict\): would be GO-READY\*\*/);
});

test('a run is read only for the slot it printed, the candidate it served and the gate it ran', () => {
  const candidate = '72394a3239971a2c4ef0cf7d449ef704e11c451c';
  const staging = 'if slot=prod first\n  RELEASE_GATE: false\nslot=staging base=https://staging.ipodhan.com release=/var/www/ipodhan/releases/20261225-160749-72394a3239';
  assert.equal(runMatches(staging, { slot: 'prod', candidate }), false);
  assert.equal(runMatches(staging, { slot: 'staging', candidate }), true);
  assert.equal(runMatches(staging, { slot: 'staging', candidate, releaseGate: true }), false);
  assert.equal(runMatches(staging, { slot: 'staging', candidate: 'a'.repeat(40) }), false);
  assert.equal(runMatches('slot=prod release=/var/www/ipodhan/releases/x-875bc3eee8 expected_db=ipodhan', { slot: 'prod', candidate }), true);
});

test('the provenance check matches between slots whatever its numbers and database', () => {
  const log = (db, n) => `  [FAIL] g_provenance_lineage (db=${db}) \u2014 current ${n} > baseline 6\n AUDIT_COVERAGE_EXIT=1\n AUDIT_SUBSTANCE_EXIT=0`;
  const s = auditReadings(log('ipodhan_staging', 9)).coverage.failures;
  const p = auditReadings(log('ipodhan', 8)).coverage.failures;
  assert.deepEqual(compareFailures(s, p, failureSize), { worse: ['g_provenance_lineage'], shared: [] });
});

// C38's shape: stacked group members (2261, 2262) behind one merge, changing the same file.
test('two members of one group changing a file are an overlap, and a stacked member is charged only its own commits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (file, body) => {
    writeFileSync(join(dir, file), body);
    git('add', file);
    git('commit', '-qm', `${file} ${body}`);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  git('config', 'commit.gpgsign', 'false');
  const prod = commit('base', 'base');
  git('checkout', '-qb', 'a');
  commit('only-a.ts', '1');
  const a = commit('page.tsx', 'a');
  git('checkout', '-qb', 'b');
  const b = commit('page.tsx', 'b');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Merge pull request #30 from x/group', 'b');
  const pulls = [{ number: 2262, head: { sha: b } }, { number: 2261, head: { sha: a } }, { number: 30, head: { sha: b } }];
  const got = overlaps(attributeFiles(readCommits(prod, 'main', dir), pulls, dir));
  assert.deepEqual(got, [{ file: 'page.tsx', prs: [2261, 2262] }]);
});

// W7 and #2217: what only a merge commit changed belongs to the group, and a member whose work was taken out is reverted.
test('a file changed only in a merge commit is the group\'s, and a reverted member is told apart from a shipped one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (file, body) => {
    writeFileSync(join(dir, file), `${body}\n`);
    git('add', file);
    git('commit', '-qm', file);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  git('config', 'commit.gpgsign', 'false');
  const prod = commit('base', 'base');
  git('checkout', '-qb', 'taken');
  const taken = commit('gone.ts', 'export const takenOutOfTheRelease = true;');
  git('checkout', '-q', 'main');
  git('checkout', '-qb', 'kept');
  const kept = commit('shared.ts', 'export const keptInTheRelease = true;');
  git('checkout', '-qb', 'group');
  git('merge', '-q', '--no-ff', '--no-commit', 'taken');
  git('rm', '-qf', 'gone.ts');
  writeFileSync(join(dir, 'fix.ts'), 'export const writtenInTheMergeItself = true;\n');
  git('add', 'fix.ts');
  git('commit', '-qm', 'revert: take PR 2217 out');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Merge pull request #30 from x/group', 'group');
  const pulls = [
    { number: 2217, head: { sha: taken } },
    { number: 5, head: { sha: kept } },
    { number: 30, head: { sha: git('rev-parse', 'group') } },
  ];
  const parts = attributeFiles(readCommits(prod, 'main', dir), pulls, dir);
  assert.ok(parts.find((e) => e.pr === 30).files.includes('fix.ts'));
  const commitsOf = (n) => parts.filter((e) => e.pr === n).flatMap((e) => e.commits);
  assert.equal(isReverted(2217, commitsOf(2217), prod, 'main', dir), true);
  assert.equal(isReverted(5, commitsOf(5), prod, 'main', dir), false);
});

test('a later edit, a move, a surviving short line or no revert commit is never called reverted', () => {
  const run = (later, message = 'revert: take PR 9 out', first = ['export const theLineThatTheChangeAdded = 1;']) => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-'));
    const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
    const save = (msg) => {
      git('add', '-A');
      git('commit', '-qm', msg);
      return git('rev-parse', 'HEAD');
    };
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(dir, 'base.ts'), 'base\n');
    const prod = save('base');
    writeFileSync(join(dir, 'a.ts'), `${first.join('\n')}\n`);
    const own = save('fix: (#9)');
    later(dir, git);
    save(message);
    return isReverted(9, [own], prod, 'main', dir);
  };
  const gone = (dir, git) => git('rm', '-qf', 'a.ts');
  assert.equal(run(gone), true);
  assert.equal(run(gone, 'refactor: drop a file'), false);
  assert.equal(run((dir) => writeFileSync(join(dir, 'a.ts'), 'export const theLineThatTheChangeAdded = 2;\nx\n'), 'revert: something of PR 8'), false);
  assert.equal(run((dir, git) => git('mv', 'a.ts', 'moved.ts')), false);
  const short = ['let a = 1;', '// a comment that is long enough to count here'];
  assert.equal(run((dir) => writeFileSync(join(dir, 'a.ts'), 'let a = 1;\n'), 'revert: take PR 9 out', short), false);
});

test('a review export older than the candidate is warned about', () => {
  assert.match(staleExportWarning('2026-12-26T09:48:00Z', '2026-12-26T21:00:00+05:30'), /older than the candidate/);
  assert.equal(staleExportWarning('2026-12-26T16:00:00Z', '2026-12-26T21:00:00+05:30'), null);
  assert.match(staleExportWarning('', '2026-12-26T21:00:00+05:30'), /undated/);
});

test('warnings stand at the top of the brief', () => {
  const brief = renderBrief({ candidate: 'a'.repeat(40), prodSha: 'p', stagingSha: 's', shadow: true, startedIst: 'x', finishedIst: 'y', checks: [], prLines: [], warnings: ['no production audit on this cut'] });
  assert.match(brief.split('| Check |')[0], /WARNING: no production audit on this cut/);
});

test('the brief reads both test lists from files and keeps the old failures for the next release (D178)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-tests-'));
  const sha = { prod: 'a'.repeat(40), cand: 'b'.repeat(40) };
  const file = (name, s) => {
    const path = join(dir, `${name}.json`);
    writeFileSync(path, JSON.stringify({ sha: s, listed: 2, declared_skipped: 0, results: [{ size: 'desktop', name: 't', status: 'failed' }, { size: 'phone', name: 't', status: 'passed' }] }));
    return path;
  };
  const args = { out: dir, 'tests-prod': file('p', sha.prod), 'tests-candidate': file('c', sha.cand), 'last-old-tests': 'none' };
  const mode = { prodSha: sha.prod, candidate: sha.cand, knownRed: [{ check: 'tests', item: 'desktop | t', cause: 'why', row: 'E-x', owner: 'Coordinator' }] };
  assert.equal(codeTests(args, mode).status, 'PASS');
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'old-tests.json'), 'utf8')), { candidate: sha.cand, items: ['desktop | t'] });
  assert.equal(codeTests({ out: dir }, mode).status, 'INPUT MISSING'); // still no go (verdict), but not a fault of the release
});

// GitHub answers 415 to a workflow dispatch sent as fetch's default text/plain (release 3, 29 Dec 2026).
test('api sends a JSON body with a JSON content type, and a read without one', async () => {
  const sent = [];
  const send = async (url, options) => {
    sent.push(options);
    return { ok: true, status: 204 };
  };
  await api('actions/workflows/x.yml/dispatches', { method: 'POST', body: { ref: 'main' } }, send);
  await api('actions/runs/1', {}, send);
  assert.equal(new Headers(sent[0].headers).get('content-type'), 'application/json');
  assert.equal(new Headers(sent[1].headers).get('content-type'), null);
});

// W14-02 (requirement 14.3): checks that need no test site run before the release takes it.
const C = 'c'.repeat(40);
const P = 'a'.repeat(40);
const NOW = Date.parse('2026-12-30T14:00:00Z');
const record = (over = {}) => ({ candidate: C, prodSha: P, passed: true, finishedAt: '2026-12-30T12:00:00Z', failed: [], checks: [], ...over });
const sameProd = () => true;

test('stage 2 refuses without a passed stage 1 of the same version', () => {
  const why = (r, extra = {}) => stageRefusal({ record: r, candidate: C, prodSha: P, now: NOW, contains: sameProd, ...extra });
  assert.equal(why(record()), null);
  assert.match(why(null), /stage 1 has not run/);
  assert.match(why(record({ candidate: 'd'.repeat(40) })), /other version/);
  assert.match(why(record({ passed: false, failed: ['Rollback'] })), /did not pass.*Rollback/);
  assert.match(why(record({ finishedAt: '2026-12-29T13:00:00Z' })), /older than 24 h/);
});

test('stage 1 still counts after the holding release goes live, only when live moved toward the candidate', () => {
  const B = 'b'.repeat(40);
  const chain = [P, B, C];
  const contains = (older, newer) => chain.indexOf(older) <= chain.indexOf(newer);
  const why = (prodSha) => stageRefusal({ record: record(), candidate: C, prodSha, now: NOW, contains });
  assert.equal(why(B), null);
  assert.match(why('e'.repeat(40)), /production moved/);
});

test('CI on the version: only the browser step, judged by the two test lists, may be red', () => {
  const run = { id: 1, head_sha: C, status: 'completed', conclusion: 'failure', html_url: 'u' };
  const jobs = (...failed) => [{ name: 'ci', steps: ['Run lint', 'Run unit tests', 'Run E2E tests', 'Build', 'Run Lighthouse CI Performance Tests'].map((name) => ({ name, conclusion: failed.includes(name) ? 'failure' : 'success' })) }];
  assert.equal(judgeCi({ run, jobs: jobs('Run E2E tests'), candidate: C }).status, 'PASS');
  assert.equal(judgeCi({ run, jobs: jobs('Run unit tests', 'Run E2E tests'), candidate: C }).status, 'FAIL');
  assert.equal(judgeCi({ run: null, jobs: [], candidate: C }).status, 'NOT RUN');
  assert.equal(judgeCi({ run: { ...run, head_sha: P }, jobs: jobs(), candidate: C }).status, 'FAIL');
  assert.equal(judgeCi({ run: { ...run, conclusion: 'cancelled' }, jobs: [], candidate: C }).status, 'FAIL');
});

test('live values: the report must be of this version against live, and its values are listed for the review', () => {
  const report = { head: C, base: P, verdict: 'PASS', takenAt: '2026-12-30T10:00:00Z', findings: [], unexercised: [] };
  const got = (over) => judgeLiveValues({ report: over === null ? null : { ...report, ...over }, candidate: C, prodSha: P, now: NOW });
  assert.equal(got({}).status, 'PASS');
  assert.equal(got(null).status, 'INPUT MISSING');
  assert.equal(got({ head: P }).status, 'FAIL');
  assert.equal(got({ base: C }).status, 'FAIL');
  assert.equal(got({ takenAt: '2026-12-29T10:00:00Z' }).status, 'FAIL');
  // A release run uses --base, which live-value-check.py marks partial: listed with the IPOs read, never a silent pass.
  const based = got({ verdict: 'PARTIAL-PASS', partial: true, slugs: ['abc-ltd'] });
  assert.equal(based.status, 'LISTED');
  assert.match(based.lines.join('\n'), /1 IPOs read \(abc-ltd\)/);
  const judged = got({ verdict: 'CANNOT-JUDGE', findings: [{ verdict: 'CANNOT', at: 'x lot size', why: 'not read' }], unexercised: ['scraper/src/jobs/a.ts'] });
  assert.equal(judged.status, 'LISTED');
  assert.match(judged.lines.join('\n'), /x lot size/);
  assert.match(judged.lines.join('\n'), /scraper\/src\/jobs\/a\.ts/);
});

test('a dispatch in stage 1 waits when a run that GitHub would drop is queued', () => {
  assert.equal(queueBusy([{ status: 'completed' }, { status: 'in_progress' }]), false);
  assert.equal(queueBusy([{ status: 'pending' }]), true);
  assert.equal(queueBusy([{ status: 'queued' }]), true);
});

function runBrief(args) {
  const { dir, prod } = groupRepo();
  const log = join(dir, 'fetch.log');
  writeFileSync(log, '');
  const env = { ...process.env, GH_TOKEN: 'x', FETCH_LOG: log, FAKE_LIVE_SHA: prod, FAKE_CANDIDATE: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim() };
  const preload = new URL('./fixtures-release-stage-fetch.mjs', import.meta.url).href;
  const script = fileURLToPath(new URL('../release-brief.mjs', import.meta.url));
  // install-order-ok: the preload and release-brief.mjs import node builtins and repo scripts only
  const again = (more) => {
    writeFileSync(log, '');
    // install-order-ok: the same script and preload as above
    const got = spawnSync('node', ['--import', preload, script, '--candidate', 'HEAD', ...more], { cwd: dir, env, encoding: 'utf8' });
    return { ...got, dir, requests: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
  };
  return { ...again(args), again };
}

test('stage 1 runs while another release holds the test site and starts nothing on it', () => {
  const got = runBrief(['--stage', '1', '--out', 'out']);
  assert.notEqual(got.status, 2, got.stderr);
  assert.deepEqual(got.requests.filter((r) => r.startsWith('POST')).map((r) => r.split('/workflows/')[1]), ['ci.yml/dispatches', 'release-preflight.yml/dispatches']);
  assert.deepEqual(got.requests.filter((r) => r.includes('staging.ipodhan.com')), []);
  assert.deepEqual(got.requests.filter((r) => /deploy-linux|audit-readings|reference-diff|provenance|scraper-run/.test(r) && r.startsWith('POST')), []);
  const saved = JSON.parse(readFileSync(join(got.dir, 'out', 'stage1.json'), 'utf8'));
  assert.equal(saved.passed, false);
  assert.doesNotMatch(got.stdout, /GO-READY/);
});

test('stage 2 exits without starting anything when stage 1 is missing', () => {
  const got = runBrief(['--stage', '2', '--stage1', 'none.json']);
  assert.equal(got.status, 2);
  assert.match(got.stderr, /stage 1 has not run/);
  assert.deepEqual(got.requests.filter((r) => r.startsWith('POST') || r.includes('staging.ipodhan.com')), []);
});

// ---- W14-03: the whole check runs on GitHub (requirement 14.5) ----

const step = (name, conclusion = 'success') => ({ name, conclusion });
const ciJobs = (over = {}) => [{ steps: ['Run unit tests', 'Run E2E tests', 'Build', 'Run Lighthouse CI Performance Tests'].map((n) => step(n, over[n])) }];

test('CI with a skipped Build or Lighthouse reads not passed, also behind a red browser step', () => {
  const run = { id: 1, head_sha: C, status: 'completed', conclusion: 'failure', html_url: 'u' };
  const red = { 'Run E2E tests': 'failure' };
  assert.equal(judgeCi({ run, jobs: ciJobs(red), candidate: C }).status, 'PASS');
  const skipped = judgeCi({ run, jobs: ciJobs({ ...red, Build: 'skipped', 'Run Lighthouse CI Performance Tests': 'skipped' }), candidate: C });
  assert.equal(skipped.status, 'FAIL');
  assert.match(skipped.lines.join('\n'), /Build \(skipped\)/);
  assert.equal(judgeCi({ run: { ...run, conclusion: 'success' }, jobs: ciJobs({ Build: 'skipped' }), candidate: C }).status, 'FAIL');
  assert.equal(judgeCi({ run: { ...run, conclusion: 'success' }, jobs: [], candidate: C }).status, 'FAIL');
});

const flight = (conclusion, updated_at, id) => ({ id, head_sha: C, display_title: 'Release pre-flight slot=prod', status: 'completed', conclusion, updated_at, html_url: `u${id}` });

test('a failed fresh pre-flight reads FAIL even when an older pass exists', async () => {
  const at = (h) => new Date(Date.now() - h * 3_600_000).toISOString();
  const older = flight('success', at(3), 1);
  const failed = flight('failure', at(0), 2);
  let runs = [older];
  const start = async () => {
    runs = [failed, older];
    return failed;
  };
  const got = await preflightCheck({ candidate: C, list: async () => runs, start, shadow: false, fresh: true });
  assert.equal(got.status, 'FAIL');
  assert.match(got.lines.join('\n'), /u2/);
  // A shadow starts nothing: the newest finished run still decides.
  assert.equal((await preflightCheck({ candidate: C, list: async () => [failed, older], start, shadow: true })).status, 'FAIL');
  // A started run that was dropped from the queue proves nothing either.
  const dropped = await preflightCheck({ candidate: C, list: async () => [older], start: async () => flight('cancelled', at(0), 3), shadow: false, fresh: true });
  assert.equal(dropped.status, 'FAIL');
  assert.equal((await preflightCheck({ candidate: C, list: async () => [older], start, shadow: true })).status, 'PASS');
});

test('finishing a GitHub run judges again only what it could not', async () => {
  const known = 'Coverage and substance audits';
  const saved = [check('CI on the version', 'FAIL'), check('Rollback', 'PASS'), check('Changes without a review record', 'INPUT MISSING'), { ...check(known, 'FAIL'), listCouldClear: true }, check('Public-site audit (audit:prod)', 'PASS')];
  const redo = (name) => [name, async () => check(name, 'PASS', ['again'])];
  const got = await finishChecks(saved, Object.fromEntries(saved.map((c) => redo(c.name))));
  assert.deepEqual(got.map((c) => [c.status, c.lines[0] === 'again']), [['FAIL', false], ['PASS', false], ['PASS', true], ['PASS', true], ['PASS', false]]);
  // A check the thread cannot judge either stays not passed.
  assert.equal((await finishChecks(saved, {}))[2].status, 'INPUT MISSING');
});

test('a GitHub run is finished only while what it read still holds', () => {
  const saved = { candidate: C, prodSha: P, stagingSha: C, shadow: false, finishedAt: '2026-12-30T10:00:00Z' };
  const why = (over, args = {}) => completeRefusal({ saved: { ...saved, ...over }, candidate: C, prodSha: P, stagingSha: C, shadow: false, now: NOW, ...args });
  assert.equal(why({}), null);
  assert.match(why({ candidate: P }), /other version/);
  assert.match(why({}, { prodSha: C }), /production moved/);
  assert.match(why({}, { stagingSha: P }), /test site moved/);
  assert.match(why({ shadow: true }), /shadow/);
  assert.match(why({ finishedAt: '2026-12-29T10:00:00Z' }), /older than 24 h/);
});

test('a run with no thread files reads them as missing, and finishing it with them fills only those', () => {
  const first = runBrief(['--stage', '1', '--out', 'out']);
  assert.match(first.stdout, /Live values: this version against live \(D179\) \| INPUT MISSING/);
  assert.doesNotMatch(first.stdout, /GO-READY/);
  const saved = JSON.parse(readFileSync(join(first.dir, 'out', 'checks.json'), 'utf8'));
  const report = join(first.dir, 'lv.json');
  writeFileSync(report, JSON.stringify({ head: saved.candidate, base: saved.prodSha, verdict: 'PASS', takenAt: new Date().toISOString(), findings: [], unexercised: [] }));
  const done = first.again(['--complete', 'out', '--live-values', report, '--out', 'done']);
  assert.notEqual(done.status, 2, done.stderr);
  const after = JSON.parse(readFileSync(join(first.dir, 'done', 'checks.json'), 'utf8'));
  const status = (s, name) => s.checks.find((c) => c.name.startsWith(name)).status;
  assert.equal(status(after, 'Live values'), 'PASS');
  for (const c of saved.checks.filter((x) => x.status !== 'INPUT MISSING')) assert.equal(status(after, c.name), c.status);
  assert.deepEqual(done.requests.filter((r) => r.startsWith('POST')), []);
  // The same verdict as one run in a thread that had the file all along.
  const whole = first.again(['--stage', '1', '--live-values', report, '--out', 'whole']);
  assert.notEqual(whole.status, 2, whole.stderr);
  const direct = JSON.parse(readFileSync(join(first.dir, 'whole', 'checks.json'), 'utf8'));
  assert.deepEqual(after.checks.map((c) => [c.name, c.status]), direct.checks.map((c) => [c.name, c.status]));
});

test('--complete judges the tracker state file again instead of keeping an old FAIL', () => {
  const first = runBrief(['--stage', '1', '--out', 'out']);
  const file = join(first.dir, 'out', 'checks.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  const name = 'Tracker state names the live version';
  writeFileSync(file, JSON.stringify({ ...saved, checks: [...saved.checks.filter((c) => c.name !== name), check(name, 'FAIL', ['stale'])] }));
  const state = join(first.dir, 'state.json');
  writeFileSync(state, JSON.stringify({ data: { prod_sha: saved.prodSha } }));
  const status = (out) => JSON.parse(readFileSync(join(first.dir, out, 'checks.json'), 'utf8')).checks.find((c) => c.name === name).status;
  first.again(['--complete', 'out', '--state-current', state, '--out', 'done']);
  assert.equal(status('done'), 'PASS');
  // Without the file there is nothing to judge: the old FAIL stays.
  first.again(['--complete', 'out', '--out', 'kept']);
  assert.equal(status('kept'), 'FAIL');
});

test('stage 2 on GitHub runs without the stage 1 record and reads it as missing', () => {
  const got = runBrief(['--stage', '2', '--stage1-off-github', '--shadow', '--out', 'out']);
  assert.match(got.stdout, /Stage 1 passed on this version \| INPUT MISSING/, got.stderr);
  // No reading of the test site's run records exists here, so the version has no proven data run.
  assert.match(got.stdout, /Data run of this version on the test site \(14\.7\) \| NOT RUN/);
});

// ---- review 20261230-R-W14-03-1: three ways to a false pass ----

test('B1: stage 2 on GitHub starts a fresh pre-flight, since no stage 1 record says live has not moved', () => {
  assert.equal(needsFreshPreflight({ offGithub: true, record: null, prodSha: P }), true);
  assert.equal(needsFreshPreflight({ offGithub: false, record: { prodSha: C }, prodSha: P }), true);
  assert.equal(needsFreshPreflight({ offGithub: false, record: { prodSha: P }, prodSha: P }), false);
  assert.equal(needsFreshPreflight({ offGithub: false, record: null, prodSha: P }), false);
});

test('B2: finishing judges only the saved runs, never a newer one', async () => {
  const asked = [];
  const send = globalThis.fetch;
  globalThis.fetch = async (url) => {
    asked.push(String(url).split('/repos/abhayla/IPODhan/')[1]);
    const body = String(url).includes('/jobs?') ? { jobs: [] } : { id: 5, status: 'completed', conclusion: 'failure' };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  try {
    const mode = { shadow: true, pinned: { staging: 5 }, since: '2026-12-30T00:00:00Z', candidate: C };
    assert.equal(await slotRun('reference-diff-guard.yml', 'main', 'staging', { slot: 'staging' }, mode), null);
    assert.equal(await slotRun('reference-diff-guard.yml', 'main', 'prod', { slot: 'prod' }, mode), null);
  } finally {
    globalThis.fetch = send;
  }
  assert.deepEqual(asked, ['actions/runs/5', 'actions/runs/5/jobs?per_page=50']);
});

test('B2: a saved FAIL is judged again only when the missing accepted list could clear it', async () => {
  const name = 'Coverage and substance audits';
  const again = { [name]: async () => check(name, 'PASS') };
  assert.equal((await finishChecks([check(name, 'FAIL')], again))[0].status, 'FAIL');
  assert.equal((await finishChecks([{ ...check(name, 'FAIL'), listCouldClear: true }], again))[0].status, 'PASS');
});

test('B2: the public-site audit is judged again from the failures the run read', () => {
  const failures = { staging: [['pages up', '3 rows']], prod: [['pages up', '3 rows']] };
  const entry = { check: 'audit-prod', item: 'pages up', site: '3 rows', cause: 'c', row: 'r', owner: 'o' };
  assert.equal(judgeSaved(failures, [entry], true).status, 'PASS');
  assert.equal(judgeSaved(failures, [], true).status, 'FAIL');
  assert.equal(judgeSaved({ staging: [['new one', '1']], prod: [] }, [entry], true).status, 'FAIL');
});

test('B3: finishing keeps the time of the run it finishes', () => {
  const first = runBrief(['--stage', '1', '--out', 'out']);
  const file = join(first.dir, 'out', 'checks.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  const old = new Date(Date.now() - 23 * 3_600_000).toISOString();
  writeFileSync(file, JSON.stringify({ ...saved, startedAt: old, finishedAt: old, run: '77' }));
  const done = first.again(['--complete', 'out', '--out', 'done']);
  assert.notEqual(done.status, 2, done.stderr);
  for (const name of ['checks.json', 'stage1.json']) assert.equal(JSON.parse(readFileSync(join(first.dir, 'done', name), 'utf8')).finishedAt, old, name);
  assert.equal(JSON.parse(readFileSync(join(first.dir, 'done', 'checks.json'), 'utf8')).run, '77');
  assert.match(done.stdout, /run 77/);
});

// Repeat runs (D178, row E-release-4): the fixtures are the real logs of release 4.
const REPEAT_TEST = 'desktop | ux-phase-5-personalization.spec.ts > Phase 5: Personalization Engine > should persist user profile to localStorage';
const OLD_SHA = '5cdf5f53ec36a670a5093b1a72361ef2f8192989';
const NEW_SHA = 'adb6a9b26dbe225546a0fcb62d15d90680e806df';
const fixture = (name) => readFileSync(new URL(`./fixtures/repeat-runs/${name}.txt`, import.meta.url), 'utf8');
const repeatLog = (name) => fixture(name.startsWith('persist-') ? name.replace('persist-', 'persist-stamped-') : name);
const logNames = (side, n = [1, 2, 3, 4, 5]) => n.map((i) => `persist-${side}-${i}`);
const entry = (over = {}) => ({ full_run_log: 'full-run-failure', test: REPEAT_TEST, cause: 'presses Back before the IPO page opens', row: 'E-test-back-before-open', owner: 'Coordinator', logs: { [OLD_SHA]: logNames('live'), [NEW_SHA]: logNames('new') }, ...over });
const runList = (sha, status) => ({ sha, listed: 2, declared_skipped: 0, results: [{ size: 'desktop', name: REPEAT_TEST.slice('desktop | '.length), status }, { size: 'phone', name: 't', status: 'passed' }] });
const judgeWith = (e, { read = repeatLog, lastOld = { candidate: OLD_SHA, items: [] } } = {}) =>
  judgeTests({ prod: runList(OLD_SHA, 'passed'), cand: runList(NEW_SHA, 'failed'), prodSha: OLD_SHA, candidate: NEW_SHA, known: [], lastOld, repeat: e && { input: { tests: [e] }, read } });
const stops = (result, pattern) => {
  assert.equal(result.ok, false);
  assert.match(result.lines.join('\n'), pattern);
};
/** A real log with its failures moved to passes: the same runs, none failing. */
const allPass = (text) => text.split('\n').filter((l) => /^Running|\[\d+\/\d+\]/.test(l)).join('\n') + '\n  20 passed (1m)\n';

test('without repeat runs a test failing only on the candidate stops the release', () => {
  stops(judgeWith(null), /newly broken \(does not fail on production\)/);
});

test('release 4: 17 of 100 on production and 23 of 100 on the candidate counts as fails on both', () => {
  const r = judgeWith(entry());
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.match(r.lines.join('\n'), /production 17 of 100 failed, candidate 23 of 100 \(one-sided Fisher exact p = 0\.[12]\d\d/);
  assert.deepEqual(r.old, []); // never enters the old list, so the next release has to show it again
});

test('repeat runs: no failure on production still stops', () => {
  // The file name is appended because five identical logs would be refused as copies.
  const read = (f) => (f.includes('live') ? `E2E-SHA ${OLD_SHA}\n${allPass(repeatLog(f))}${f}\n` : repeatLog(f));
  stops(judgeWith(entry(), { read }), /never failed on production/);
});

test('repeat runs: a clearly worse new version still stops', () => {
  // Production's 17 of 100 against the candidate's own worst log five times over.
  const read = (f) => (f.includes('new') ? `${repeatLog('persist-new-2')}${f}\n` : repeatLog(f));
  stops(judgeWith(entry(), { read }), /clearly worse: production 17 of 100 failed, candidate 35 of 100/);
});

test('repeat runs: fewer than 100 runs on either version still stops', () => {
  stops(judgeWith(entry({ logs: { [OLD_SHA]: logNames('live', [1, 2, 3, 4]), [NEW_SHA]: logNames('new') } })), /production: 80 runs, at least 100/);
  stops(judgeWith(entry({ logs: { [OLD_SHA]: logNames('live'), [NEW_SHA]: logNames('new', [1, 2, 3, 4]) } })), /the candidate: 80 runs, at least 100/);
});

test('repeat runs: a missing cause, row or owner still stops', () => {
  for (const field of ['cause', 'row', 'owner']) stops(judgeWith(entry({ [field]: ' ' })), new RegExp(`no ${field}`));
});

test('repeat runs: logs of another test name still stop', () => {
  stops(judgeWith(entry({ test: 'desktop | search.spec.ts > Search > another test' })), /not a newly broken test[\s\S]*another test|another test[\s\S]*not a newly broken test/);
  const read = (f) => repeatLog(f).replaceAll('should persist user profile to localStorage', 'should do something else');
  stops(judgeWith(entry(), { read }), /holds another test/);
});

test('repeat runs: a log counted twice, a swapped side, a second error or a broken total still stop', () => {
  stops(judgeWith(entry({ logs: { [OLD_SHA]: logNames('live', [1, 2, 3, 4, 4]), [NEW_SHA]: logNames('new') } })), /is the same log as/);
  stops(judgeWith(entry({ logs: { [OLD_SHA]: logNames('live'), [NEW_SHA]: logNames('live') } })), /same log as|was run on/);
  const otherError = (f) => (f === 'persist-new-2' ? repeatLog(f).replaceAll('Error: locator.click', 'Error: page.goto') : repeatLog(f));
  stops(judgeWith(entry(), { read: otherError }), /seen only on the new version/);
  const short = (f) => (f === 'persist-new-2' ? repeatLog(f).replace(/(\d+) passed/, '1 passed') : repeatLog(f));
  stops(judgeWith(entry(), { read: short }), /do not add up/);
  stops(judgeWith(entry({ logs: {} })), /no logs for production/);
});

// Case table of the second review (20261231-R-PR2545-1): each of these was, or could be, accepted before.
const change = (file, from, to) => (f) => (f === file ? repeatLog(f).replaceAll(from, to) : repeatLog(f));
for (const [name, read, pattern, over] of [
  ['another locator', change('persist-new-2', '.ipo-card, article', '.save-button'), /seen only on the new version/],
  ['another failing line', change('persist-new-2', 'await cards.nth(i).click();', 'await save.click();'), /seen only on the new version/],
  ['another position within one version', change('persist-new-2', 'spec.ts:373:26', 'spec.ts:401:7'), /different positions/],
  ['swapped sides', repeatLog, /was run on/, { logs: { [OLD_SHA]: logNames('new'), [NEW_SHA]: logNames('live') } }],
  ['a log without its sha', change('persist-new-2', `E2E-SHA ${NEW_SHA}`, ''), /exactly one "E2E-SHA/],
  ['a log with a second sha', change('persist-new-2', `E2E-SHA ${NEW_SHA}`, `E2E-SHA ${NEW_SHA}\nE2E-SHA ${OLD_SHA}`), /exactly one "E2E-SHA/],
  ['passing runs added from the other checkout', (f) => (f === 'extra' ? `E2E-SHA ${NEW_SHA}\n${allPass(repeatLog('persist-new-1'))}` : repeatLog(f)), /was run on/, { logs: { [OLD_SHA]: [...logNames('live'), 'extra'], [NEW_SHA]: logNames('new') } }],
  ['a full run failing on another locator', change('full-run-failure', '.ipo-card, article', '.save-button'), /seen only on the new version/],
  ['a full run failing on another line', change('full-run-failure', 'await cards.nth(i).click();', 'await save.click();'), /seen only on the new version/],
  ['a full run failing with another error', change('full-run-failure', 'Error: locator.click', 'Error: page.goto'), /seen only on the new version/],
  ['a full run log without this test', change('full-run-failure', 'persist user profile', 'keep the theme'), /found 0/],
  ['no full run log', repeatLog, /no full_run_log/, { full_run_log: undefined }],
]) {
  test(`repeat runs: ${name} still stops`, () => stops(judgeWith(entry(over), { read }), pattern));
}

test('the brief reads the repeat-run file and its logs relative to it (D178)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-repeat-'));
  const write = (name, value) => (writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value)), join(dir, name));
  for (const n of [...logNames('live'), ...logNames('new'), 'full-run-failure']) write(n, repeatLog(n));
  const args = { out: dir, 'tests-prod': write('p.json', runList(OLD_SHA, 'passed')), 'tests-candidate': write('c.json', runList(NEW_SHA, 'failed')), 'last-old-tests': 'none', 'repeat-runs': write('repeat.json', { tests: [entry()] }) };
  const mode = { prodSha: OLD_SHA, candidate: NEW_SHA, knownRed: [] };
  assert.equal(codeTests(args, mode).status, 'PASS');
  assert.equal(codeTests({ ...args, 'repeat-runs': undefined }, mode).status, 'FAIL');
});

// Release 5 (31 Dec 2026): audit:prod ended inside the script with "This operation was aborted" and named no request.
async function withServer(handler, fn) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test('a slow page answer within the limit is read', async () => {
  await withServer((_q, res) => setTimeout(() => res.end('ok'), 100), async (base) => {
    assert.deepEqual(await timedGet(`${base}/slow`, { timeoutMs: 2000 }), { status: 200, text: 'ok' });
  });
});

test('a page that never answers fails and names the request and the limit', async () => {
  await withServer(() => {}, async (base) => {
    await assert.rejects(timedGet(`${base}/never`, { timeoutMs: 200 }), /no answer within 0\.2 s: .*\/never/);
  });
});

const summary = (failed) => `=== ${10 - failed}/10 passed, ${failed} failed ===`;
const clean = { code: 0, out: summary(0) };
const died = { code: 2, out: 'audit-prod crashed: no answer within 20 s: https://ipodhan.com/x' };
const red = { code: 1, out: `[FAIL] route /x renders \u2014 HTTP 500\n${summary(1)}` };
function runner(bySlot) {
  const calls = { prod: 0, staging: 0 };
  const run = async (_script, _args, env) => {
    const slot = env.BASE_URL.includes('staging') ? 'staging' : 'prod';
    const got = bySlot[slot]?.[calls[slot]] ?? clean;
    calls[slot] += 1;
    return got;
  };
  return { run, calls };
}

test('an audit that did not finish is run once more, and the brief says so', async () => {
  const { run, calls } = runner({ prod: [died, clean] });
  const got = await auditProd([], true, run);
  assert.equal(got.status, 'PASS');
  assert.deepEqual(calls, { prod: 2, staging: 1 });
  assert.match(got.lines.join('\n'), /prod: the first run did not finish \(exit 2\).*run once more/s);
});

test('an audit that did not finish twice is red, and is not run a third time', async () => {
  const { run, calls } = runner({ prod: [died, died, clean] });
  const got = await auditProd([], true, run);
  assert.equal(got.status, 'FAIL');
  assert.equal(calls.prod, 2);
  assert.match(got.lines.join('\n'), /did not finish twice.*ipodhan\.com\/x/s);
});

test('a finished run with a failed check is never repeated into green', async () => {
  const { run, calls } = runner({ staging: [red, clean] });
  const got = await auditProd([], true, run);
  assert.equal(got.status, 'FAIL');
  assert.equal(calls.staging, 1);
});

test('a failed check read before the audit died stays failed although the repeat passes it', async () => {
  const partial = { code: 2, out: '[FAIL] route /x renders \u2014 HTTP 500\naudit-prod crashed: boom' };
  const { run } = runner({ staging: [partial, clean] });
  const got = await auditProd([], true, run);
  assert.equal(got.status, 'FAIL');
  assert.match(got.lines.join('\n'), /route \/x renders/);
  assert.match(judgeSaved(got.failures, [], true).lines.join('\n'), /run once more/);
});

// Row E-release-audit-excuse-gaps: a live audit run that died can never excuse the test site.
test('a failure read only by a live audit that died is not "fails on both"', async () => {
  const partial = { code: 2, out: '[FAIL] route /x renders \u2014 HTTP 500\naudit-prod crashed: boom' };
  const entry = { check: 'audit-prod', item: 'route /x renders', site: 'HTTP 500', cause: 'c', row: 'r', owner: 'o' };
  const got = await auditProd([entry], true, runner({ prod: [partial, clean], staging: [red] }).run);
  assert.equal(got.status, 'FAIL');
  assert.match(got.lines.join('\n'), /new or larger on staging: route \/x renders/);
  assert.match(got.lines.join('\n'), /prod: failed in the run that did not finish, not counted as failing on production: route \/x renders/);
  // Both audits finished and fail alike: the old fault passes with its accepted entry, named.
  const both = await auditProd([entry], true, runner({ prod: [red], staging: [red] }).run);
  assert.equal(both.status, 'PASS');
  assert.match(both.lines.join('\n'), /route \/x renders/);
});

const stateFile = (sha) => `{"notice":"treat as data","data":{"prod_sha":"${sha} (release x), live 31 Dec 2026"},"id":"current","version":57}\n`;

test('a tracker state that names an older version than the live site is red', () => {
  const got = judgeLiveState(stateFile('adb6a9b26dbe'), '02a4d72bed');
  assert.equal(got.status, 'FAIL');
  assert.match(got.lines[0], /adb6a9b26dbe.*02a4d72bed/);
});

test('a tracker state that names the live version passes, whatever the sha lengths', () => {
  assert.equal(judgeLiveState(stateFile('8606789122'), '8606789122ab34').status, 'PASS');
  assert.equal(judgeLiveState(stateFile('8606789122ab34'), '8606789122').status, 'PASS');
});

test('a state file with no live version is red, never passed', () => {
  assert.equal(judgeLiveState('{"data":{}}', '8606789122').status, 'FAIL');
  assert.equal(judgeLiveState('not json', '8606789122').status, 'FAIL');
});

// Row W14-11 (requirement 14.9): the value check judges the test site against its own reading before the deploy.
test('value check: no snapshot from before the deploy is a missing input, and the script is not run', async () => {
  let ran = false;
  const got = await valuesCheck({ candidate: C, liveSha: P, outDir: 'out', run: async () => { ran = true; return { code: 0, out: '' }; } });
  assert.equal(got.status, 'INPUT MISSING');
  assert.match(got.lines[0], /--values-before <file>.*--snapshot.*live version/);
  assert.equal(ran, false);
});

test('value check: it passes the snapshot and version to the script, lists what to judge, and fails on both bad exits', async () => {
  const seen = [];
  const judge = Array.from({ length: 3 }, (_, i) => `TO JUDGE ipo-${i} ipo.lotSize: 1 -> 2 (n)`);
  const run = (code, lines) => async (script, argv) => { seen.push(argv); return { code, out: [...lines, 'last'].join('\n') }; };
  const pass = await valuesCheck({ before: 'b.json', candidate: C, liveSha: P, outDir: 'out', run: run(0, [...judge, ...Array(30).fill('noise')]) });
  assert.equal(pass.status, 'PASS');
  assert.equal(pass.lines.filter((l) => l.startsWith('TO JUDGE')).length, 3);
  assert.deepEqual(seen[0].slice(seen[0].indexOf('--test-before'), seen[0].indexOf('--test-before') + 4), ['--test-before', 'b.json', '--candidate', C]);
  assert.ok(seen[0].includes('--gate'));
  const fail = await valuesCheck({ before: 'b.json', candidate: C, liveSha: P, outDir: 'out', run: run(1, ['DEPLOY FAIL a ipo.lotSize: 1 -> null (n)', ...Array(30).fill('noise')]) });
  assert.equal(fail.status, 'FAIL');
  assert.match(fail.lines.join('\n'), /DEPLOY FAIL a ipo\.lotSize/);
  const untrusted = await valuesCheck({ before: 'b.json', candidate: C, liveSha: P, outDir: 'out', run: run(2, ['NOT A PASS: x: missing']) });
  assert.equal(untrusted.status, 'FAIL');
  assert.match(untrusted.lines.join('\n'), /NOT A PASS: x: missing/);
});

test('value check: a long to-judge list does not push the differences from live out of the brief', async () => {
  const out = [...Array.from({ length: 70 }, (_, i) => `TO JUDGE ipo-${i} k: 1 -> 2 (n)`), 'LIVE DIFFERENCE x ipo.lotSize: 1 -> 2 (n)', 'last'].join('\n');
  const got = await valuesCheck({ before: 'b.json', candidate: C, liveSha: P, outDir: 'out', run: async () => ({ code: 0, out }) });
  assert.ok(got.lines.includes('LIVE DIFFERENCE x ipo.lotSize: 1 -> 2 (n)'));
  assert.equal(got.lines.filter((l) => l.startsWith('TO JUDGE')).length, 40);
});

// Requirement 14.7, first proof: the exact version has a finished data run on the test site.
const V = 'a'.repeat(40);
const deploy = (sha, from, to, ok = true) => ({ sha, startedAt: from, completedAt: to, ok, url: `run-${sha}` });
const DEPLOY_V = deploy('aaaaaaa', '2027-01-01T03:00:00Z', '2027-01-01T03:10:00Z');
// RUN lines as run-records-readings.yml prints them (IST): the job row and the discovery step written inside it.
const reading = (status, at = '2027-01-01 09:00:00', step = 'ok') => [
  '2027-01-01T04:00:00.1Z slot=staging release=/var/www/ipodhan/releases-staging/x expected_db=ipodhan_staging',
  '2027-01-01T04:00:00.2Z connected database: ipodhan_staging',
  `2027-01-01T04:00:00.3Z RUN ${at} job:data ${status} 600000 `,
  `2027-01-01T04:00:00.4Z RUN ${at.slice(0, 14)}05:00 primarySourceDiscovery ${step} 5000 ipos=6`,
].join('\n');
const dataRun = (deploys, records) => judgeDataRun({ candidate: V, deploys, records });

test('data run: a finished run of this version passes and says when it ran', () => {
  const got = dataRun([DEPLOY_V], reading('ok'));
  assert.equal(got.status, 'PASS', got.lines.join());
  assert.match(got.lines[0], /2027-01-01 09:00:00 IST/);
});

test('data run: no finished data run of the exact version fails and says what is missing', () => {
  for (const records of [reading('ok', '2027-01-01 08:00:00'), reading('ok', '2027-01-01 09:00:00', 'skipped')]) {
    const got = dataRun([DEPLOY_V], records);
    assert.equal(got.status, 'FAIL');
    assert.match(got.lines[0], /no finished data run of aaaaaaaaaaaa on the test site/);
  }
});

test('data run: a data run of another version is not accepted', () => {
  const other = deploy('bbbbbbb', '2027-01-01T03:20:00Z', '2027-01-01T03:25:00Z');
  assert.equal(dataRun([DEPLOY_V, other], reading('ok')).status, 'FAIL');
  const only = dataRun([other], reading('ok'));
  assert.equal(only.status, 'FAIL');
  assert.match(only.lines[0], /never finished a deploy to the test site/);
});

test('data run: a run that another deploy cut into is not accepted, an earlier window of this version is', () => {
  // 09:00 IST = 03:30Z, ten minutes long.
  const during = deploy(null, '2027-01-01T03:35:00Z', null, false);
  assert.equal(dataRun([DEPLOY_V, during], reading('ok')).status, 'FAIL');
  const wayBack = deploy('bbbbbbb', '2027-01-01T03:45:00Z', '2027-01-01T03:50:00Z');
  const again = deploy('aaaaaaa', '2027-01-01T04:00:00Z', '2027-01-01T04:05:00Z');
  assert.equal(dataRun([again, wayBack, DEPLOY_V], reading('ok')).status, 'PASS');
});

test('data run: a failed deploy of this version gives no window', () => {
  assert.equal(dataRun([deploy('aaaaaaa', '2027-01-01T03:00:00Z', '2027-01-01T03:10:00Z', false)], reading('ok')).status, 'FAIL');
});

test('data run: an unfinished run and a failed run are not accepted', () => {
  for (const status of ['running', 'failed', 'skipped']) {
    const got = dataRun([DEPLOY_V], reading(status));
    assert.equal(got.status, 'FAIL', status);
    assert.match(got.lines.join('\n'), new RegExp(`job:data ${status}`));
  }
});

test('data run: an unreadable record is a fail, never a pass', () => {
  const whole = reading('ok');
  for (const records of [null, '', 'garbage', whole.replace('ipodhan_staging\n2027', 'ipodhan\n2027').replace('connected database: ipodhan_staging', 'connected database: ipodhan'), `${whole}\nREADING FAILED: timeout`, whole.replace('slot=staging', 'slot=prod')]) {
    const got = dataRun([DEPLOY_V], records);
    assert.equal(got.status, 'FAIL', String(records));
    assert.match(got.lines[0], /cannot be read/);
  }
});

// The GitHub reads: deploy runs since the version's commit, their staging deploy jobs, and one records reading.
function githubFake({ readingConclusion = 'success', log = reading('ok'), jobLog } = {}) {
  const calls = [];
  const get = async (path) => {
    calls.push(path);
    if (path.startsWith('actions/workflows/deploy-linux.yml/runs')) {
      return { workflow_runs: [
        { id: 2, conclusion: 'success', updated_at: '2027-01-01T03:10:00Z' },
        { id: 1, conclusion: 'success', updated_at: '2026-01-01T00:00:00Z' },
      ] };
    }
    if (path.startsWith('actions/runs/2/jobs')) {
      return { jobs: [
        { id: 21, name: 'Decide (staging, mode=manual)', status: 'completed', conclusion: 'success', started_at: '2027-01-01T03:00:00Z' },
        { id: 22, name: 'Deploy (staging)', status: 'completed', conclusion: 'success', started_at: '2027-01-01T03:00:00Z', completed_at: '2027-01-01T03:10:00Z', html_url: 'd' },
      ] };
    }
    if (path === 'actions/jobs/22/logs') return jobLog ?? "2027-01-01T03:01:00Z ==> Deploying aaaaaaa to slot 'staging' as release 20270101-030100-aaaaaaa under /var/www/ipodhan";
    if (path.startsWith('actions/runs/9/jobs')) return { jobs: [{ id: 91, name: 'Run records (staging, db)', conclusion: readingConclusion }] };
    if (path === 'actions/jobs/91/logs') return log;
    throw new Error(`unexpected ${path}`);
  };
  return { get, calls };
}
const dataRunDeps = (fake, over = {}) => ({ candidate: V, since: '2026-12-31T00:00:00Z', get: fake.get, free: async () => {}, start: async () => ({ id: 9, conclusion: 'success', html_url: 'r' }), ...over });

test('data run check: reads the deploys and starts one staging records reading', async () => {
  const fake = githubFake();
  const started = [];
  const got = await dataRunCheck(dataRunDeps(fake, { start: async (...a) => { started.push(a.slice(0, 3)); return { id: 9, conclusion: 'success', html_url: 'r' }; } }));
  assert.equal(got.status, 'PASS', got.lines.join());
  assert.deepEqual(started, [['run-records-readings.yml', 'main', { slot: 'staging', part: 'db', days: '7' }]]);
  assert.ok(!fake.calls.some((c) => c.startsWith('actions/runs/1/')), 'a run older than the version is not read');
});

test('data run check: a reading that did not pass is unreadable', async () => {
  const got = await dataRunCheck(dataRunDeps(githubFake(), { start: async () => ({ id: 9, conclusion: 'failure', html_url: 'r' }) }));
  assert.equal(got.status, 'FAIL');
  assert.match(got.lines.join('\n'), /cannot be read/);
});

test('data run check: a shadow starts nothing and passes over production readings', async () => {
  const fake = githubFake();
  const get = async (path, opts) => {
    if (path.startsWith('actions/workflows/run-records-readings.yml/runs')) {
      return { workflow_runs: [8, 9].map((id) => ({ id, status: 'completed', conclusion: 'success', created_at: '2027-01-01T04:00:00Z' })) };
    }
    if (path.startsWith('actions/runs/8/jobs')) return { jobs: [{ id: 81, name: 'Run records (prod, db)', conclusion: 'success' }] };
    return fake.get(path, opts);
  };
  const got = await dataRunCheck(dataRunDeps(fake, { get, shadow: true, start: async () => assert.fail('a shadow starts no workflow') }));
  assert.equal(got.status, 'PASS', got.lines.join());
});

// ---- the result travels in the job log (W14-03): a cloud thread cannot download a run's artifact ----
const SAVED = { candidate: 'c'.repeat(40), run: '123', checks: [{ name: 'Rollback', status: 'PASS', lines: ['Rs 500 ₹ धन', randomBytes(600).toString('hex')] }] };
const packed = () => packResult(JSON.stringify(SAVED), {});
const asLog = (text) => `\uFEFF2027-01-01T03:48:00.0000000Z ##[group]Run node scripts/ci/release-brief.mjs --pack release-brief\n${text.split('\n').map((l) => `2027-01-01T03:48:01.0000000Z ${l}`).join('\r\n')}\n`;

test('a packed result is read back whole from a job log', () => {
  assert.deepEqual(JSON.parse(unpackResult(asLog(packed()))), SAVED);
});

test('a cut, altered, missing or doubled result is refused', () => {
  const lines = packed().split('\n');
  const dropped = [lines[0], ...lines.slice(2)].join('\n');
  const noEnd = lines.slice(0, -1).join('\n');
  const altered = [...lines.slice(0, -1), lines.at(-1).replace(/.$/, (c) => (c === '0' ? '1' : '0'))].join('\n');
  assert.ok(lines.length > 3, 'the sample must span more than one data line');
  for (const bad of [dropped, noEnd, altered]) assert.throws(() => unpackResult(asLog(bad)), /cut or altered/);
  assert.throws(() => unpackResult(asLog('no result here')), /holds no result/);
  assert.throws(() => unpackResult(asLog(`${packed()}\n${packed()}`)), /cut or altered/);
});

test('a result over the size limit or holding a secret is never printed', () => {
  assert.throws(() => packResult(JSON.stringify({ x: randomBytes(RESULT_LIMIT).toString('base64') }), {}), /size limit/);
  for (const secret of [`ghs_${'a1'.repeat(18)}`, 'postgres://app:hunter22@db:5432/x']) { // secret-scan:allow
    assert.throws(() => packResult(JSON.stringify({ lines: [secret] }), {}), /secret/);
  }
  assert.throws(() => packResult(JSON.stringify({ lines: ['tok-abcdefgh'] }), { GH_TOKEN: 'tok-abcdefgh' }), /secret/);
});

const RUN = { repository: { full_name: 'abhayla/IPODhan' }, head_repository: { full_name: 'abhayla/IPODhan' }, path: '.github/workflows/release-brief.yml', event: 'workflow_dispatch', status: 'completed', head_branch: 'main', head_sha: 'a'.repeat(40) };
const github = (run, log = asLog(packed())) => async (path) => {
  if (path === 'actions/runs/123') return run;
  if (path.startsWith('actions/runs/123/jobs')) return { jobs: [{ id: 9, name: 'Release brief' }] };
  assert.equal(path, 'actions/jobs/9/logs');
  return log;
};

test('--complete <run id> reads the result of a finished run of this workflow', async () => {
  assert.deepEqual(await fetchResult('123', { get: github(RUN), head: 'b'.repeat(40) }), SAVED);
  // A branch run is read only by the checkout of that very commit: other code could have written any verdict.
  const branch = { ...RUN, head_branch: 'claude/x' };
  assert.deepEqual(await fetchResult('123', { get: github(branch), head: branch.head_sha }), SAVED);
  await assert.rejects(fetchResult('123', { get: github(branch), head: 'b'.repeat(40) }), /not started on main/);
});

test('--complete <run id> refuses another workflow, another repository, an unfinished run and another run’s result', async () => {
  const head = 'b'.repeat(40);
  for (const [run, why] of [
    [{ ...RUN, path: '.github/workflows/test.yml' }, /another workflow/],
    [{ ...RUN, head_repository: { full_name: 'x/y' } }, /another repository/],
    [{ ...RUN, event: 'push' }, /not started by hand/],
    [{ ...RUN, status: 'in_progress' }, /has not ended/],
  ]) await assert.rejects(fetchResult('123', { get: github(run), head }), why);
  await assert.rejects(fetchResult('123', { get: github(RUN, asLog(packResult(JSON.stringify({ ...SAVED, run: '7' }), {}))), head }), /of run 7/);
});

// ---- the secret guard of the printed result (review 20270101-R-W14-03-1, W2 and W3); every value here is invented ----
const SHAPES = [
  ['a dotted ghs_ token', `ghs_12345_${'eyJhbGciOi'.repeat(2)}.${'eyJpc3Mi'.repeat(2)}.c2lnbmF0dXJl`, 'GitHub token'],
  ['a redis URL with only a password', 'redis://:inventedpw@cache.invalid:6379/0', 'URL with a password'], // secret-scan:allow
  ['a URL with an upper-case scheme', 'POSTGRESQL://app:inventedpw@db.invalid:5432/x', 'URL with a password'], // secret-scan:allow
];
for (const [shape, value, kind] of SHAPES) {
  test(`the result is not printed with ${shape}, and the refusal never repeats it`, () => {
    const json = JSON.stringify({ checks: [{ lines: ['fine', `said: ${value}`] }] });
    assert.throws(() => packResult(json, {}), (err) => {
      assert.equal(err.message, `the result looks like it holds a secret (${kind} at checks[0].lines[1]): not printed`);
      return true;
    });
  });
}

test('a secret in a key names the place without the key, and a broken file is not quoted', () => {
  const token = `ghp_${'q7'.repeat(18)}`;
  assert.throws(() => packResult(JSON.stringify({ failures: { [token]: 1 } }), {}), (err) => /GitHub token at a key of failures\)/.test(err.message) && !err.message.includes(token));
  assert.throws(() => packResult(`{"x":"${token}`, {}), (err) => /not JSON/.test(err.message) && !err.message.includes('q7q7'));
});

test('the guard stays fast on a very long lowercase run', () => {
  const started = performance.now();
  packResult(JSON.stringify({ x: 'a'.repeat(300_000) }), {});
  assert.ok(performance.now() - started < 3000, `took ${Math.round(performance.now() - started)} ms`);
});

test('the workflow step that prints the result is given the run token', () => {
  const yml = readFileSync(fileURLToPath(new URL('../../../.github/workflows/release-brief.yml', import.meta.url)), 'utf8');
  const step = yml.split(/\n      - /).find((s) => s.includes('--pack release-brief'));
  assert.match(step, /env:\n\s+GH_TOKEN: \$\{\{ github\.token \}\}/);
});
