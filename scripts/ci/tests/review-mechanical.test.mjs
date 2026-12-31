// Self-test of scripts/ci/review-mechanical.mjs (rule independent-review.md R10). Builtins only.
import test from 'node:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

test('goTiming passes at once: a GO one second after the last audit needs no time gap (D260)', () => {
  assert.equal(go({ goAt: '2026-12-26T14:45:01+05:30' }).ok, true);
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
  const run = `Live values run: @ ${sha} 2 values need a waiver; IPOs not judged: none`;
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
  assert.equal(bad(good.replace('PASS @ bbbbbbbbbbbb', 'WAIVED @ bbbbbbbbbbbb - 0 values, exchange scraper only, the save step is not reached coordinator (owner) 10:30 IST\nLive values run: @ bbbbbbbbbbbb 0 values need a waiver; IPOs not judged: none'), undefined), '');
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

// Row E-github-checks-queued: PR Gate skips lint and unit tests on a draft. Skipped must never read as tested.
test('ciReading reports skipped lint and unit tests as not run, on a draft and on a PR just marked ready', () => {
  const runs = [
    { name: REQUIRED_PR_CHECKS[0], status: 'completed', conclusion: 'skipped' },
    { name: REQUIRED_PR_CHECKS[1], status: 'completed', conclusion: 'success' },
    { name: 'Web production build (next build)', status: 'completed', conclusion: 'skipped' },
  ];
  for (const draft of [true, false]) {
    const r = ciReading(runs, REQUIRED_PR_CHECKS, { draft });
    assert.equal(r.ok, false);
    assert.equal(r.bad.length, 1);
    assert.match(r.bad[0], /^Lint, Type-check & Unit Tests: not run/);
  }
});

// The command itself, against a stand-in `gh`: a variable the command never defined passed every pure-function test.
test('dispatch command runs end to end and names a read path file that was renamed away', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fake-gh-'));
  try {
    writeFileSync(path.join(dir, 'gh'), `#!/usr/bin/env node
const u = process.argv[3];
const gate = "on:\\n  pull_request:\\n    paths:\\n      - '**'\\n";
const out = u.includes('/check-runs') ? { check_runs: [] }
  : u.includes('/status') ? { statuses: [] }
  : u.includes('/files') ? [{ filename: 'web/lib/moved.ts', previous_filename: 'scraper/src/moved.ts', status: 'renamed' }]
  : u.includes('/contents/') ? { content: Buffer.from(gate).toString('base64') }
  : { head: { sha: 'a'.repeat(40) }, base: { sha: 'b'.repeat(40) }, body: 'Review tier: 1', title: 'ci: x', created_at: '2026-12-29T00:00:00Z', changed_files: 1, mergeable: true };
process.stdout.write(JSON.stringify(out));
`);
    chmodSync(path.join(dir, 'gh'), 0o755);
    const script = fileURLToPath(new URL('../review-mechanical.mjs', import.meta.url));
    // install-order-ok: review-mechanical.mjs imports builtins only, so no package is loaded
    const r = spawnSync(process.execPath, [script, 'dispatch', '1'], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` } });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stdout, /live-value-check/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
