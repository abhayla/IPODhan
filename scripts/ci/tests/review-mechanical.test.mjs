// Self-test of scripts/ci/review-mechanical.mjs (rule independent-review.md R10). Builtins only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { prGateRuns, prGatePatterns, ciReading, shaMatches, cutTiming, waiverOk, parseZoned, REQUIRED_PR_CHECKS, statusReading, readAllPages, paperworkReading } from '../review-mechanical.mjs';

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

test('cutTiming: 2 h gap, HOTFIX, and unmeasured never passes', () => {
  const s = '2026-12-16T09:30:00Z';
  assert.equal(cutTiming({ started: s, plannedCut: '2026-12-16T11:30:00Z' }).ok, true);
  assert.equal(cutTiming({ started: s, plannedCut: '2026-12-16T11:29:00Z' }).ok, false);
  assert.equal(cutTiming({ started: s, plannedCut: '2026-12-16T13:00:00Z', branchCreated: '2026-12-16T10:00:00Z' }).ok, false);
  assert.equal(cutTiming({ started: s, plannedCut: '2026-12-16T09:40:00Z', hotfix: true }).ok, true);
  assert.equal(cutTiming({ plannedCut: '2026-12-16T11:30:00Z' }).ok, false);
  assert.equal(cutTiming({ started: s }).ok, false);
});

test('cutTiming rejects times without a zone (B39), same answer on any host zone', () => {
  // B37 W1 case: 05:30 IST vs a 07:00 cut is 90 min (FAIL); read as UTC it was 420 min (false pass).
  const noZone = cutTiming({ started: '2026-12-17T05:30:00', plannedCut: '2026-12-17T07:00:00' });
  assert.equal(noZone.ok, false);
  assert.match(noZone.why, /zone/);
  assert.equal(cutTiming({ started: '2026-12-17T05:30:00+05:30', plannedCut: '2026-12-17T07:00:00+05:30' }).ok, false);
  assert.equal(cutTiming({ started: '2026-12-17T05:30:00+05:30', plannedCut: '2026-12-17T07:00:00Z' }).ok, true);
  assert.equal(cutTiming({ started: '2026-12-16T09:30:00Z', plannedCut: '2026-12-16T17:00:00' }).ok, false);
  assert.equal(cutTiming({ started: '2026-12-16T09:30:00Z', plannedCut: '2026-12-16T17:00:00Z', branchCreated: '2026-12-16T12:00' }).ok, false);
  assert.equal(cutTiming({ started: '2026-12-16', plannedCut: '2026-12-17' }).ok, false);
  assert.equal(cutTiming({ started: '16 Dec 2026 09:30', plannedCut: '2026-12-16T17:00:00Z' }).ok, false);
  assert.equal(cutTiming({ started: '2026-12-16T15:00:00+05:30', plannedCut: '2026-12-16T17:00:00+05:30' }).ok, true);
  assert.equal(cutTiming({ started: '2026-12-16T05:00:00Z', plannedCut: '2026-12-16T07:00:00Z' }).ok, true);
  assert.equal(cutTiming({ started: '2026-12-16T05:00:01Z', plannedCut: '2026-12-16T07:00:00Z' }).ok, false);
});

test('cutTiming gives the same answer under TZ=UTC and TZ=Asia/Kolkata', async () => {
  // Mixed input: old code read the zoneless cut in the host zone (420 min on UTC, 90 min on IST), so it differed by host.
  const { execFileSync } = await import('node:child_process'); // install-order-ok: builtins-only child, imports no package
  const code = "import('./scripts/ci/review-mechanical.mjs').then(m=>console.log(JSON.stringify([m.cutTiming({started:'2026-12-17T05:30:00+05:30',plannedCut:'2026-12-17T07:00:00'}).ok,m.cutTiming({started:'2026-12-17T05:30:00+05:30',plannedCut:'2026-12-17T07:00:00+05:30'}).ok])))";
  const run = (tz) => execFileSync(process.execPath, ['-e', code], { env: { ...process.env, TZ: tz }, encoding: 'utf8' }).trim();
  assert.equal(run('UTC'), '[false,false]');
  assert.equal(run('Asia/Kolkata'), '[false,false]');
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
const good = 'Review tier: 1\nTracker row: E-x\n\n## Self-check\n- clock: IST\n\nFix kind: LIVE-PATH\nSpec case: none - no new case\nLive values: PASS @ bbbbbbbbbbbb';
const reading = (over = {}) => paperworkReading({
  pr: { body: good, title: 'fix(scraper): x', mergeable: true, head: { sha: head }, ...over.pr },
  filenames: over.filenames ?? ['scraper/src/a.ts'],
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

test('a live values waiver needs the run line and one line per value on this head', () => {
  const by = 'coordinator (owner) 10:00 IST';
  const sha = 'bbbbbbbbbbbb';
  const waiver = (n, run, ...values) => `${good.replace(`PASS @ ${sha}`, `WAIVED @ ${sha} - ${n} values, read in the RHP ${by}`)}\n${run}\n`
    + values.map(([v, at = sha]) => `Live value waived @ ${at}: ${v} :: RHP page 12, offer table row ${by}`).join('\n');
  const bad = (body) => reading({ pr: { body } }).bad.join('; ');
  const run = `Live values run: @ ${sha} 2 values need a waiver`;
  assert.equal(bad(waiver(2, run, ['a ipos.x'], ['a ipos.y'])), '');
  assert.match(bad(waiver(0, '')), /needs the script's line/);
  assert.match(bad(waiver(0, run)), /needs 2 values waived/);
  assert.match(bad(waiver(2, run, ['a ipos.x'], ['A  ipos.X'])), /carries 1/);
  assert.match(bad(waiver(2, run, ['a ipos.x'], ['a ipos.y', 'aaaaaaaaaaaa'])), /carries 1/);
});

test('a read or save path change needs the live values line on the exact head', () => {
  const bad = (body, filenames) => reading({ pr: { body }, filenames }).bad.join('; ');
  const without = good.replace('\nLive values: PASS @ bbbbbbbbbbbb', '');
  for (const f of ['scraper/src/services/filing-persister.ts', 'scraper/scripts/extract_filing.py', 'scraper/scripts/persist-filing.ts', 'packages/shared/src/repositories/r.ts', 'packages/shared/src/utils/s.ts']) {
    assert.match(bad(without, [f]), /live-value-check/, f);
  }
  assert.doesNotMatch(bad(without, ['web/app/page.tsx', 'scraper/src/a.test.ts', 'scraper/scripts/test_x.py']), /live-value/);
  assert.match(bad(good.replace('PASS @ bbbbbbbbbbbb', 'PASS @ aaaaaaaaaaaa'), undefined), /is not the head/);
  assert.match(bad(good.replace('PASS @', 'PARTIAL-PASS @'), undefined), /live-value-check/);
  assert.match(bad(good.replace('PASS @ bbbbbbbbbbbb', 'CANNOT-JUDGE @ bbbbbbbbbbbb'), undefined), /live-value-check/);
  assert.match(bad(good.replace('PASS @ bbbbbbbbbbbb', 'WAIVED @ bbbbbbbbbbbb - looks fine'), undefined), /live-value-check/);
  assert.equal(bad(good.replace('PASS @ bbbbbbbbbbbb', 'WAIVED @ bbbbbbbbbbbb - 0 values, exchange scraper only, the save step is not reached coordinator (owner) 10:30 IST\nLive values run: @ bbbbbbbbbbbb 0 values need a waiver'), undefined), '');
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

test('a scraper, write path or reader change records its case in a module spec or says why not', () => {
  const bare = good.replace('\nSpec case: none - no new case', '');
  const bad = (body, filenames, pr = {}) => reading({ pr: { body, ...pr }, filenames }).bad.join('; ');
  for (const f of ['scraper/src/a.ts', 'scraper/scripts/extract_filing.py', 'packages/shared/src/write-path/x.ts']) {
    assert.match(bad(bare, [f]), /Spec case/, f);
    assert.equal(bad(good, [f]), '', f);
    assert.equal(bad(`${bare}\nSpec case: module 3 page - Oswal P/E range`, [f]), '', f);
    assert.match(bad(bare, [f, 'docs/modules/document-reading-spec.md']), /Spec case/, 'the pointer file records nothing');
  }
  assert.match(bad(`${bare}\nSpec case: none`, ['scraper/src/a.ts']), /Spec case/, 'a reason is required');
  assert.match(bad(`${bare}\nSpec case: module 3 page`, ['scraper/src/a.ts']), /Spec case/, 'the case must be named');
  for (const empty of ['none', 'module 3 page']) assert.match(bad(`${bare}\nSpec case: ${empty}\nReview tier: 1`, ['scraper/src/a.ts']), /Spec case/, `${empty}: the next line is not the reason`);
  assert.match(bad(`${bare}\n<!-- Spec case: none - hidden -->`, ['scraper/src/a.ts']), /Spec case/);
  for (const f of ['scraper/tests/a.test.ts', 'scraper/scripts/test_extract.py', 'web/app/page.tsx']) assert.equal(bad(bare, [f]), '', f);
  assert.equal(bad(`${bare}\nGroup members: #1, #2`, ['scraper/src/a.ts']), '');
  const passed = `${bare}\nReview: PASS @ ${head.slice(0, 12)}`;
  assert.equal(bad(passed, ['scraper/src/a.ts'], { created_at: '2026-12-26T08:00:00Z' }), '', 'already open with a PASS');
  assert.match(bad(passed, ['scraper/src/a.ts'], { created_at: '2026-12-27T08:00:00Z' }), /Spec case/);
  assert.match(bad(bare, ['scraper/src/a.ts'], { created_at: '2026-12-26T08:00:00Z' }), /Spec case/, 'open without a PASS');
});
