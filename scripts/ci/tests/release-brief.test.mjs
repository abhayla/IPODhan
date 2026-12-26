import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditBroken, auditProdFailures, auditReadings, dataRunReading, failureSize, FULL_TEST_JOBS, fullTestGaps, stepBudgets, check, compareFailures, guardLines, isDocPath, runMatches, isTestPath, renderBrief, reviewGaps, verdict } from '../release-brief.mjs';
import { assertUnitsListed, attributeFiles, closedPullsSince, releaseSinceIso, prOfSubject, pullsInRelease, overlaps, readCommits, releaseShas } from '../release-overlap.mjs';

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

test('dataRunReading: the first data wake since the start, and how it ended', () => {
  const since = Date.parse('2026-12-27T10:00:00Z');
  const l = (t, text) => `2026-12-27T${t}Z scraper-wake: ${text}`;
  const start = (t, job = 'data') => l(t, `wake-starting: job=${job}, lock x is free; starting a cycle`);
  const read = (...lines) => dataRunReading(lines.join('\n'), since);
  assert.equal(read().state, 'none');
  assert.equal(read(start('09:00:00'), l('09:30:00', 'wake-complete: job=data the cycle finished')).state, 'none', 'a run from before does not count');
  assert.equal(read(l('10:05:00', 'wake-skipped: job=data - a cycle is already running')).state, 'none', 'a skipped wake does not count');
  assert.equal(read(start('10:05:00')).state, 'running');
  assert.equal(read(start('10:05:00'), start('10:06:00', 'live'), l('10:07:00', 'wake-complete: job=live the cycle finished')).state, 'running', 'another job ending is not this run');
  assert.equal(read(start('10:05:00'), l('10:40:00', 'wake-complete: job=data the cycle finished cleanly')).state, 'complete');
  assert.equal(read(start('10:05:00'), l('10:40:00', 'wake-failed: job=data the cycle exited non-zero')).state, 'failed');
  assert.equal(read(start('10:05:00'), l('12:05:00', 'ceiling-tripped: the 7200s hung-process ceiling (job=data) fired')).state, 'failed');
});

test('the wake script names the job on every line that ends a run', () => {
  const sh = readFileSync('scripts/scraper-wake.sh', 'utf8');
  for (const kind of ['wake-starting', 'wake-complete', 'wake-failed', 'wake-interrupted', 'ceiling-tripped']) {
    const line = sh.split('\n').find((x) => x.trim().startsWith(`log "${kind}`));
    assert.match(line ?? '', /job=\$SCRAPER_JOB/, kind);
  }
});

test('full test run: every listed job must finish; skipped or missing does not count', () => {
  const all = FULL_TEST_JOBS.map((name) => ({ name, conclusion: 'success' }));
  assert.deepEqual(fullTestGaps(all), []);
  assert.match(fullTestGaps(all.slice(1))[0], /did not run/);
  assert.match(fullTestGaps([{ ...all[0], conclusion: 'skipped' }, ...all.slice(1)])[0], /skipped/);
});

test('full test job names are PR Gate job names, and PR Gate can be dispatched on a candidate', () => {
  const gate = readFileSync('.github/workflows/pr-gate.yml', 'utf8');
  for (const name of FULL_TEST_JOBS) assert.ok(gate.includes(`\n    name: ${name}\n`), name);
  assert.match(gate, /\n {2}workflow_dispatch:\n/);
  assert.match(gate, /GITHUB_EVENT_NAME" != "pull_request"/);
});

test('step budgets mark the step that ran over, and the total wait against 4 hours', () => {
  const lines = stepBudgets({
    oldestMergedAt: '2026-12-27T06:00:00Z', candidateAt: '2026-12-27T06:50:00Z',
    startedAt: '2026-12-27T07:40:00Z', finishedAt: '2026-12-27T10:30:00Z',
  });
  assert.doesNotMatch(lines[0], /OVER/);
  assert.match(lines[1], /50 min \(budget 30 min\) OVER/);
  assert.match(lines[2], /170 min \(budget 75 min\) OVER/);
  assert.match(lines[3], /270 min \(budget 240 min\) OVER/);
  assert.match(stepBudgets({})[0], /not measured/);
});
