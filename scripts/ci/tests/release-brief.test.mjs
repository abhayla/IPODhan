import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, codeTests, auditBroken, auditProdFailures, auditReadings, failureSize, check, compareFailures, guardLines, isDocPath, runMatches, isTestPath, renderBrief, overlapLines, reviewGaps, verdict, stageRefusal, judgeCi, judgeLiveValues, queueBusy, preflightCheck } from '../release-brief.mjs';
import { exportProblem, inputArgs, latestFor, packInputs, readReviews, staleExportWarning } from '../release-reviews.mjs';
import { readKnownRed } from '../release-known-red.mjs';
import { judgeReleaseGo } from '../release-gaps.mjs';
import { assertUnitsListed, attributeFiles, closedPullsSince, releaseSinceIso, prOfSubject, pullsInRelease, overlaps, readCommits, releaseShas, isReverted } from '../release-overlap.mjs';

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
  const got = spawnSync('node', ['--import', preload, script, '--candidate', 'HEAD', ...args], { cwd: dir, env, encoding: 'utf8' });
  return { ...got, dir, requests: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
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

const jsonLines = (dir, name, docs) => {
  const file = join(dir, name);
  writeFileSync(file, docs.map((d) => JSON.stringify(d)).join('\n'));
  return file;
};

function threadInputs() {
  const dir = mkdtempSync(join(tmpdir(), 'inputs-'));
  const reviews = jsonLines(dir, 'reviews.txt', [
    { id: '20261230-R-X-1', updatedAt: '2026-12-30T10:00:00Z', data: { stage: 'R', sha: C, pr: 1200, verdict: 'PASS', findings: [{ note: 'PRIVATE finding text' }] } },
    { id: '20261230-REL-X-1', updatedAt: '2026-12-30T11:00:00Z', data: { stage: 'REL', sha: C, verdict: 'GO', go_at: '2026-12-30T16:00:00+05:30', proof_done: '2026-12-30T15:00:00+05:30', audit_done: '2026-12-30T15:00:00+05:30', blockers: 'none', note: 'PRIVATE note' } },
  ]);
  const known = { check: 'tests', item: 'desktop | a', row: 'E-1', owner: 'Coordinator', cause: 'PRIVATE cause' };
  const knownRed = jsonLines(dir, 'known.txt', [{ id: 'r', data: { known_red: [known, { ...known, item: 'desktop | b', cause: '' }], history: 'PRIVATE history' } }]);
  const list = (sha) => ({ sha, listed: 3, declared_skipped: 0, results: [{ size: 'desktop', name: 'a', status: 'failed', error: 'PRIVATE trace' }, { size: 'desktop', name: 'b', status: 'failed' }, { size: 'phone', name: 'a', status: 'passed' }] });
  const testsProd = jsonLines(dir, 'live.json', [list(P)]);
  const testsCandidate = jsonLines(dir, 'new.json', [list(C)]);
  const lastOld = jsonLines(dir, 'old.json', [{ candidate: P, items: ['desktop | a', 'desktop | b'] }]);
  const liveValues = jsonLines(dir, 'lv.json', [{ head: C, base: P, verdict: 'PASS', takenAt: new Date().toISOString(), findings: [], unexercised: [], snapshot: 'PRIVATE rows' }]);
  return { dir, files: { reviews: [reviews], knownRed, testsProd, testsCandidate, lastOld, liveValues } };
}

test('the inputs sent to GitHub give the same verdict as the thread\'s files and carry no tracker text', () => {
  const { dir, files } = threadInputs();
  const out = join(dir, 'bundle');
  packInputs({ candidate: C, ...files, outDir: out });
  for (const f of readdirSync(out)) assert.doesNotMatch(readFileSync(join(out, f), 'utf8'), /PRIVATE/, f);

  const got = inputArgs(out, C);
  assert.deepEqual(got.warnings, []);
  const now = Date.parse('2026-12-30T12:00:00Z');
  const verdicts = (a) => {
    const records = readReviews(a.reviews);
    const tests = codeTests({ ...a, out: mkdtempSync(join(tmpdir(), 'o-')) }, { prodSha: P, candidate: C, knownRed: readKnownRed(a['known-red']) });
    return [exportProblem(records, now), judgeReleaseGo({ records, candidate: C }).ok, latestFor(records, 1200).verdict, tests.status,
      tests.lines.filter((l) => !l.startsWith('old failure ')),
      judgeLiveValues({ report: JSON.parse(readFileSync(a['live-values'], 'utf8')), candidate: C, prodSha: P, now: Date.now() }).status];
  };
  const asThread = { reviews: files.reviews, 'known-red': files.knownRed, 'tests-prod': files.testsProd, 'tests-candidate': files.testsCandidate, 'last-old-tests': files.lastOld, 'live-values': files.liveValues };
  assert.deepEqual(verdicts(got.args), verdicts(asThread));
  // An entry with no cause stays refused after packing.
  assert.equal(verdicts(got.args)[3], 'FAIL');
});

test('a missing input still reads INPUT MISSING, and inputs packed for another version count as missing', () => {
  const { dir, files } = threadInputs();
  const out = join(dir, 'bundle');
  packInputs({ candidate: C, reviews: files.reviews, lastOld: 'none', outDir: out });
  const got = inputArgs(out, C);
  assert.deepEqual(Object.keys(got.args).sort(), ['last-old-tests', 'reviews']);
  assert.equal(got.args['last-old-tests'], 'none');
  const other = inputArgs(out, P);
  assert.deepEqual(other.args, {});
  assert.match(other.warnings[0], /packed for/);
  assert.match(inputArgs(join(dir, 'absent'), C).warnings[0], /no manifest/);
});

test('a brief run with no inputs reads them as missing, and one with inputs for it reads them', () => {
  const bare = runBrief(['--stage', '1', '--out', 'out']);
  assert.match(bare.stdout, /Live values: this version against live \(D179\) \| INPUT MISSING/);
  assert.match(bare.stdout, /Changes without a review record \| (INPUT MISSING|FAIL)/);
  const wrong = runBrief(['--stage', '1', '--out', 'out', '--inputs', 'absent']);
  assert.match(wrong.stdout, /WARNING: no inputs were read: no manifest/);
  assert.match(wrong.stdout, /Live values: this version against live \(D179\) \| INPUT MISSING/);
});
