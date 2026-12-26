// Self-test of scripts/ci/review-mechanical.mjs (rule independent-review.md R10). Builtins only.
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { prGateRuns, prGatePatterns, ciReading, shaMatches, goTiming, waiverOk, parseZoned, REQUIRED_PR_CHECKS, statusReading, readAllPages, paperworkReading } from '../review-mechanical.mjs';

test('ciReading names every non-green check and every missing required check', () => {
  const r = ciReading([
    { name: 'lint', status: 'completed', conclusion: 'success' },
    { name: 'unit', status: 'completed', conclusion: 'failure' },
    { name: 'e2e', status: 'in_progress', conclusion: null },
    { name: 'docs', status: 'completed', conclusion: 'skipped' },
  ], ['lint', 'Review lines']);
  assert.equal(r.ok, false);
  assert.deepEqual(r.bad, ['unit: failure', 'e2e: in_progress', 'Review lines: MISSING']);
  assert.equal(ciReading([{ name: 'a', status: 'completed', conclusion: 'success' }]).ok, true);
});

test('ciReading fails on zero check runs (conflicting PR)', () => {
  const r = ciReading([]);
  assert.equal(r.ok, false);
  assert.match(r.bad[0], /no check runs/);
});

test('shaMatches needs 7+ hex and a prefix of the head', () => {
  assert.equal(shaMatches('abcdef1', 'ABCDEF1234'), true);
  assert.equal(shaMatches('abcdef', 'abcdef1234'), false);
  assert.equal(shaMatches('abcdef2', 'abcdef1234'), false);
  assert.equal(shaMatches(undefined, 'abc'), false);
});

const CANDIDATE = '0123456789abcdef0123456789abcdef01234567';
const GOOD = {
  candidate: CANDIDATE, goSha: CANDIDATE.slice(0, 12), goAt: '2026-12-26T15:10:00+05:30',
  proofDone: '2026-12-26T14:30:00+05:30', auditDone: '2026-12-26T14:45:00+05:30', blockers: 'none',
};
const go = (over) => goTiming({ ...GOOD, ...over });

test('goTiming passes a GO on the candidate, after the last proof and audit, with no open blocker', () => {
  assert.equal(go({}).ok, true, go({}).why);
  assert.equal(go({ goSha: CANDIDATE }).ok, true);
});

test('goTiming refuses a GO that is not on the exact candidate sha', () => {
  assert.match(go({ goSha: 'fedcba987654' }).why, /not on the candidate/);
  assert.equal(go({ goSha: CANDIDATE.slice(0, 11) }).ok, false);
  assert.equal(go({ goSha: undefined }).ok, false);
  assert.match(go({ candidate: CANDIDATE.slice(0, 12) }).why, /full 40-hex/);
});

test('goTiming refuses a GO recorded before the last proof or the last audit finished', () => {
  assert.match(go({ goAt: '2026-12-26T14:20:00+05:30' }).why, /before the last staging proof/);
  assert.match(go({ goAt: '2026-12-26T14:40:00+05:30' }).why, /before the last audit/);
  assert.equal(go({ goAt: GOOD.auditDone }).ok, false);
});

test('goTiming refuses an open or unstated blocker', () => {
  assert.match(go({ blockers: 'B1,B2' }).why, /open blocker\(s\): B1,B2/);
  assert.match(go({ blockers: undefined }).why, /unmeasured/);
});

test('goTiming refuses a time that is missing or has no zone (B39)', () => {
  for (const key of ['goAt', 'proofDone', 'auditDone']) {
    assert.match(go({ [key]: undefined }).why, /unmeasured/);
    assert.match(go({ [key]: '2026-12-26T15:10:00' }).why, /unmeasured/);
    assert.equal(go({ [key]: '2026-12-26' }).ok, false);
  }
});

test('goTiming gives the same answer under TZ=UTC and TZ=Asia/Kolkata', async () => {
  const code = `import('./scripts/ci/review-mechanical.mjs').then(m=>console.log(JSON.stringify(m.goTiming(${JSON.stringify(GOOD)}).ok)))`;
  for (const TZ of ['UTC', 'Asia/Kolkata']) {
    assert.equal(execFileSync(process.execPath, ['-e', code], { // install-order-ok: the child imports review-mechanical.mjs, builtins only
      encoding: 'utf8', env: { ...process.env, TZ } }).trim(), 'true');
  }
});

test('the timing command takes the flags the rule documents and exits 1 on a refusal', async () => {
  // install-order-ok: review-mechanical.mjs imports builtins and sibling scripts only
  const run = (blockers) => spawnSync(process.execPath, ['scripts/ci/review-mechanical.mjs', 'timing',
    `--candidate=${CANDIDATE}`, `--go-sha=${GOOD.goSha}`, `--go-at=${GOOD.goAt}`,
    `--proof-done=${GOOD.proofDone}`, `--audit-done=${GOOD.auditDone}`, `--blockers=${blockers}`], { encoding: 'utf8' });
  assert.equal(run('none').status, 0);
  assert.equal(run('B1').status, 1);
});

test('parseZoned accepts Z, offsets and a space separator only', () => {
  assert.equal(parseZoned('2026-12-16T09:30:00Z'), Date.parse('2026-12-16T09:30:00Z'));
  assert.equal(parseZoned('2026-12-16 15:00:00+0530'), Date.parse('2026-12-16T09:30:00Z'));
  assert.ok(Number.isNaN(parseZoned('2026-12-16T09:30:00')));
  assert.ok(Number.isNaN(parseZoned(undefined)));
});

test('waiverOk requires the R5 wording with an IST time', () => {
  assert.equal(waiverOk('WAIVED: F2 cosmetic only coordinator (owner) 17:05 IST'), true);
  assert.equal(waiverOk('WAIVED: F2 cosmetic only coordinator (owner)'), false);
  assert.equal(waiverOk('WAIVED: F2 cosmetic only coordinator (owner) 17:05'), false);
  assert.equal(waiverOk('WAIVED: F2 cosmetic only author 17:05'), false);
});

test('REQUIRED_PR_CHECKS: an absent required workflow is named, never read as green (B40)', () => {
  const only = REQUIRED_PR_CHECKS.slice(0, 1).map((name) => ({ name, status: 'completed', conclusion: 'success' }));
  const r = ciReading(only, REQUIRED_PR_CHECKS);
  assert.equal(r.ok, false);
  assert.deepEqual(r.bad, [`${REQUIRED_PR_CHECKS[1]}: MISSING`]);
});

test('statusReading names a pending or failed legacy status', () => {
  const r = statusReading([{ context: 'ci/x', state: 'pending' }, { context: 'ci/y', state: 'success' }, { context: 'ci/z', state: 'failure' }]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.bad, ['status ci/x: pending', 'status ci/z: failure']);
  assert.equal(statusReading([]).ok, true);
});

test('readAllPages reads every page and refuses a partial list', async () => {
  const mk = (n, from) => Array.from({ length: n }, (_, i) => ({ name: `c${from + i}` }));
  const pages = { 1: { check_runs: mk(100, 0) }, 2: { check_runs: mk(3, 100) } };
  const all = await readAllPages(async (p) => pages[p], 'check_runs');
  assert.equal(all.length, 103);
  await assert.rejects(readAllPages(async () => ({ check_runs: mk(100, 0) }), 'check_runs', 100, 2), /refusing to read a partial list/);
});

test('pr-gate path filter: docs-only PRs do not owe the pr-gate check, code PRs do (B40 F1/F2)', async () => {
  const { readFileSync } = await import('node:fs');
  const patterns = prGatePatterns(readFileSync(new URL('../../../.github/workflows/pr-gate.yml', import.meta.url), 'utf8'));
  assert.equal(prGateRuns(['CLAUDE.md'], patterns), false);
  assert.equal(prGateRuns(['.claude/rules/independent-review.md', 'docs/design/x.md'], patterns), false);
  assert.equal(prGateRuns(['docs/ops/accepted-flag-differences.json'], patterns), false);
  assert.equal(prGateRuns(['docs/reviews/failure-classes/a.json'], patterns), true);
  assert.equal(prGateRuns(['CLAUDE.md', 'scripts/ci/review-mechanical.mjs'], patterns), true);
  assert.equal(prGateRuns(['web/app/page.tsx'], patterns), true);
});

test('ciReading reads only the newest run of each check; a superseded cancelled run is not a failure', () => {
  const runs = [
    { name: 'Review lines', status: 'completed', conclusion: 'cancelled', started_at: '2026-12-16T14:13:51Z', id: 1 },
    { name: 'Review lines', status: 'completed', conclusion: 'success', started_at: '2026-12-16T14:14:10Z', id: 2 },
  ];
  assert.equal(ciReading(runs, ['Review lines']).ok, true);
  assert.equal(ciReading([...runs].reverse(), ['Review lines']).ok, true);
  const newestBad = [runs[1], { ...runs[0], started_at: '2026-12-16T14:20:00Z', id: 3 }];
  assert.deepEqual(ciReading(newestBad).bad, ['Review lines: cancelled']);
});

test('ciReading: Review lines red on a live draft is expected (row B24); on a ready PR it is still red', () => {
  const runs = [
    { name: 'lint', status: 'completed', conclusion: 'success', started_at: '2026-12-19T01:00:00Z', id: 1 },
    { name: 'Review lines', status: 'completed', conclusion: 'failure', started_at: '2026-12-19T01:00:00Z', id: 2 },
  ];
  assert.equal(ciReading(runs, ['lint', 'Review lines'], { draft: true }).ok, true);
  assert.deepEqual(ciReading(runs, ['lint', 'Review lines']).bad, ['Review lines: failure']);
  const other = [{ ...runs[0], conclusion: 'failure' }, runs[1]];
  assert.deepEqual(ciReading(other, [], { draft: true }).bad, ['lint: failure']);
});

const head = 'b'.repeat(40);
const good = 'Review tier: 1\nTracker row: E-x\n\n## Self-check\n- clock: IST\n\nFix kind: LIVE-PATH';
const reading = (over = {}) => paperworkReading({
  pr: { body: good, title: 'fix(scraper): x', mergeable: true, head: { sha: head }, ...over.pr },
  filenames: ['scraper/src/a.ts'],
  computed: { tier: '1', rank: 2, scriptOnly: false, ...over.computed },
  row: over.row === undefined ? { data: { id: 'E-x', author_model: 'claude-sonnet-5-6' } } : over.row,
  checkRuns: over.checkRuns ?? [{ name: 'unit', status: 'completed', conclusion: 'success' }, { name: 'Review lines', status: 'completed', conclusion: 'failure' }],
  statuses: [],
  required: ['unit'],
});

test('paperwork passes with a red Review lines check, which cannot be green before the review', () => {
  assert.deepEqual(reading().bad, []);
});

test('each paperwork fault is named', () => {
  const bad = (over) => reading(over).bad.join('; ');
  assert.match(bad({ pr: { body: good.replace('## Self-check\n- clock: IST\n', '## Self-check\n\n## Other\ntext') } }), /Self-check/);
  assert.match(bad({ pr: { body: good.replace('Fix kind: LIVE-PATH', '') } }), /Fix kind/);
  assert.match(bad({ pr: { body: good.replace('Tracker row: E-x', '') } }), /Tracker row/);
  assert.match(bad({ pr: { body: good.replace('tier: 1', 'tier: 2') } }), /less strict/);
  assert.match(bad({ row: null }), /tracker row not read/);
  assert.match(bad({ row: { id: 'E-x' } }), /no author_model/);
  assert.match(bad({ row: { id: 'E-y', author_model: 'm' } }), /row file is E-y/);
  assert.match(bad({ pr: { mergeable: false } }), /merge conflict/);
  assert.match(bad({ checkRuns: [{ name: 'unit', status: 'in_progress', conclusion: null }] }), /unit: in_progress/);
});

test('exempt and script-only PRs are not sent to a reviewer', () => {
  assert.equal(reading({ computed: { tier: 'exempt', rank: 0 } }).review, false);
  assert.match(reading({ computed: { tier: '2', rank: 1, scriptOnly: true } }).why, /Review: SCRIPT/);
});

test('a cancelled unexpanded matrix job is superseded only by a green expanded one', () => {
  const ghost = { name: 'Read (${{ matrix.shard }}/2)', status: 'completed', conclusion: 'cancelled' };
  assert.equal(ciReading([ghost, { name: 'Read (1/2)', status: 'completed', conclusion: 'success' }]).ok, true);
  assert.equal(ciReading([ghost, { name: 'unit', status: 'completed', conclusion: 'success' }]).ok, false);
});
