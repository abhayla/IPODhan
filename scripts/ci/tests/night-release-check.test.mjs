import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  briefFindings, browserFindings, EXPECTED_CHECKS, inNightWindow, issueAction, main, releaseRunning, report, runner, withoutSecrets,
} from '../night-release-check.mjs';
import { check } from '../release-brief.mjs';

const NIGHT_INPUTS = [
  'Live values: this version against live (D179)', 'Tracker state names the live version',
  'Code tests on production and the candidate (D178)', 'Changes without a review record',
];
const brief = (over = {}) => EXPECTED_CHECKS.map((n) => over[n] ?? check(n, NIGHT_INPUTS.includes(n) ? 'INPUT MISSING' : 'PASS'));
const names = (f) => f.map((x) => x.name);

test('a clean night has no finding: inputs only a release thread has, and what waits on main, are not faults', () => {
  const size = 'Release size and reader split (D180)';
  assert.deepEqual(briefFindings(brief({ [size]: check(size, 'FAIL', ['31 fixes, at most 10']) })), []);
});

test('a planted broken check is named with its cause', () => {
  const name = 'No GMP on public surfaces';
  const got = briefFindings(brief({ [name]: check(name, 'FAIL', ["could not run: Cannot find module 'x'"]) }));
  assert.deepEqual(got, [{ name: `${name}: FAIL`, cause: "could not run: Cannot find module 'x'" }]);
});

test('a check that is gone, did not run, or lost an input it has at night is named', () => {
  const got = briefFindings(brief({ Rollback: check('Rollback', 'INPUT MISSING', ['no file']), 'CI on the version': check('CI on the version', 'NOT RUN') })
    .filter((c) => c.name !== 'Secret scan'));
  assert.deepEqual(names(got), ['Check missing from the brief: Secret scan', 'CI on the version: NOT RUN', 'Rollback: INPUT MISSING']);
});

test('a skipped pre-flight is not a finding, and only then', () => {
  const p = 'Pre-flight (production settings and migration replay)';
  const checks = brief({ [p]: check(p, 'FAIL', ['no passing run']) });
  assert.deepEqual(briefFindings(checks, { skipped: [p] }), []);
  assert.equal(briefFindings(checks).length, 1);
});

test('every expected check name is one the release script writes', () => {
  const source = readFileSync(new URL('../release-brief.mjs', import.meta.url), 'utf8');
  for (const name of EXPECTED_CHECKS) assert.ok(source.includes(`'${name}'`), name);
});

const list = (...results) => ({ listed: results.length, results: results.map(([name, status]) => ({ size: 'phone', name, status })) });

test('a test red on both versions is old; one that passes on live and fails or never ran on main is named', () => {
  const live = list(['old', 'failed'], ['a', 'passed'], ['b', 'flaky']);
  assert.deepEqual(browserFindings({ live, candidate: list(['old', 'failed'], ['a', 'passed'], ['b', 'passed']) }), []);
  const got = browserFindings({ live, candidate: list(['old', 'failed'], ['a', 'failed'], ['b', 'not-run']) });
  assert.deepEqual(names(got), ['Browser tests did not finish on the main version', '2 browser test(s) pass on live and fail on main']);
  assert.match(got[1].cause, /phone \| a; phone \| b/);
});

const NOW = Date.parse('2027-01-02T21:45:00Z');
const run = (over) => ({ id: 2, path: '.github/workflows/release-brief.yml', event: 'workflow_dispatch', head_branch: 'main', triggering_actor: { type: 'User' }, html_url: 'u', ...over });
const running = (runs, holds = []) => releaseRunning({ holds, runs, ownRunId: '1', now: NOW });

test('a release is seen by a person’s run, a release branch or a hand hold, never by the night’s or the test site’s own', () => {
  assert.equal(running([]), null);
  assert.equal(running([run({ triggering_actor: { type: 'Bot' } }), run({ id: 1 }), run({ event: 'schedule' }), run({ path: '.github/workflows/secret-scan.yml' })]), null);
  assert.match(running([run({})]), /release-brief\.yml is running on main/);
  assert.match(running([run({ event: 'push', head_branch: 'release/prod-2027-01-02', path: '.github/workflows/pr-gate.yml' })]), /release\/prod/);
  const hold = { number: 9, created_at: '2027-01-02T20:00:00Z', body: 'until: 2027-01-02T23:00:00Z\nheld for a release' };
  assert.match(running([], [hold]), /issue #9/);
  // An automatic hold is a candidate on the test site until live contains it.
  const auto = { ...hold, body: `${hold.body}\nauto-sha: ${'a'.repeat(40)}` };
  assert.match(running([], [auto]), /issue #9/);
  assert.equal(releaseRunning({ holds: [auto], runs: [], ownRunId: '1', now: NOW, inLive: () => true }), null);
});

test('the night starts only between 02:30 and 06:30 IST', () => {
  const at = (utc) => inNightWindow(Date.parse(`2027-01-02T${utc}:00Z`));
  assert.deepEqual([at('20:59'), at('21:00'), at('21:40'), at('01:00'), at('01:01'), at('08:30')], [false, true, true, true, false, false]);
});

test('one issue: created when red, rewritten only when the points change, closed by a clean night', () => {
  const findings = [{ name: 'Rollback: FAIL', cause: 'no branch' }];
  assert.equal(issueAction({ open: null, findings: [], runUrl: 'r' }).op, 'none');
  const made = issueAction({ open: null, findings, runUrl: 'r1' });
  assert.equal(made.op, 'create');
  assert.match(made.body, /Rollback: FAIL\*\*\n {2}no branch/);
  assert.equal(issueAction({ open: { body: made.body }, findings: [{ name: 'Rollback: FAIL', cause: 'other words' }], runUrl: 'r2' }).op, 'none');
  assert.equal(issueAction({ open: { body: made.body }, findings: [{ name: 'Secret scan: FAIL', cause: 'x' }], runUrl: 'r2' }).op, 'update');
  assert.equal(issueAction({ open: { body: made.body }, findings: [], runUrl: 'r3' }).op, 'close');
});

test('report writes the issue with the night-check label', async () => {
  const sent = [];
  const call = async (path, opts) => (opts ? (sent.push([path, opts]), { number: 7 }) : []);
  assert.equal(await report([{ name: 'A: FAIL', cause: 'c' }], { call, runUrl: 'r' }), 7);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0][1].body.labels, ['night-check']);
});

test('a cause that looks like a secret is not published', () => {
  const [got] = withoutSecrets([{ name: 'x', cause: 'postgres://user:hunter2@host/db refused' }], {}); // secret-scan:allow (dummy)
  assert.equal(got.name, 'x');
  assert.doesNotMatch(got.cause, /hunter2/);
});

test('when a release starts, only the runs the night started are cancelled', async () => {
  let released = false;
  const posts = [];
  let listed = 0;
  const call = async (path, opts) => {
    if (opts) return posts.push(path);
    if (path.startsWith('issues?')) return [];
    if (path.startsWith('actions/runs?')) return { workflow_runs: released ? [run({ id: 99 })] : [] };
    if (path.startsWith('commits/')) return { sha: 'h' };
    if (path.startsWith('actions/workflows/ci.yml/runs')) {
      listed += 1;
      // The list before the dispatch is empty; after it, a person's run and the night's own appear.
      return { workflow_runs: listed === 1 ? [] : [run({ id: 40, head_sha: 'h' }), run({ id: 41, head_sha: 'h', triggering_actor: { type: 'Bot' } })] };
    }
    return { status: 'in_progress', html_url: 'u' };
  };
  const night = runner({ call, env: { GITHUB_RUN_ID: '1' }, wait: async () => { released = true; } });
  assert.equal(await night.start('ci.yml', 'main', {}, 'h'), 41);
  await assert.rejects(night.ended([41], 10), /release-brief\.yml is running/);
  assert.deepEqual(posts, ['actions/workflows/ci.yml/dispatches', 'actions/runs/41/cancel']);
});

const yml = readFileSync(new URL('../../../.github/workflows/test.yml', import.meta.url), 'utf8');

test('the schedule runs the night job and none of the full suite, and takes no server or test-site queue', () => {
  assert.match(yml, /schedule:\n {4}- cron: '40 21 \* \* \*'/);
  const job = yml.slice(yml.indexOf('\n  night:'), yml.indexOf('\n  lint:'));
  assert.match(job, /if: github\.event_name == 'schedule' \|\| inputs\.night/);
  assert.doesNotMatch(job, /self-hosted|deploy-linux|secrets\./);
  const lint = yml.slice(yml.indexOf('\n  lint:'), yml.indexOf('\n  unit-tests:'));
  assert.match(lint, /github\.event_name != 'schedule' && !inputs\.night/);
});

const idle = { giveWay: async () => {}, cancelStarted: async () => {} };
const drive = async (over) => {
  const lines = [];
  const posts = [];
  const call = async (path, opts) => (opts ? (posts.push(path), { number: 5 }) : []);
  const code = await main({ GH_TOKEN: 't' }, { night: idle, call, log: (l) => lines.push(l), ...over });
  return { code, lines, posts };
};

test('a clean night prints one line and writes nothing', async () => {
  const got = await drive({ run: async () => ({ findings: [], what: 'x against live y' }) });
  assert.deepEqual(got, { code: 0, lines: ['Night release check: clean, x against live y'], posts: [] });
});

test('a red night, and a night check that crashes, name the point in one line and write one issue', async () => {
  const red = await drive({ run: async () => ({ findings: [{ name: 'Rollback: FAIL', cause: 'c' }], what: 'w' }) });
  assert.deepEqual(red.lines, ['Night release check: 1 red point(s), w, issue #5: Rollback: FAIL']);
  assert.deepEqual([red.code, red.posts], [1, ['issues']]);
  const crashed = await drive({ run: async () => { throw new Error('boom'); } });
  assert.match(crashed.lines[0], /The night check itself could not run/);
  assert.equal(crashed.lines.length, 1);
});

test('a night with no result cancels its own run, so the staleness watch does not count it', async () => {
  const lines = [];
  const posts = [];
  await main({ GH_TOKEN: 't', GITHUB_RUN_ID: '12', GITHUB_EVENT_NAME: 'schedule' }, {
    night: idle, now: Date.parse('2027-01-02T08:30:00Z'), wait: async () => {}, log: (l) => lines.push(l),
    call: async (path) => posts.push(path),
  });
  assert.deepEqual(posts, ['actions/runs/12/cancel']);
  assert.match(lines[0], /skipped/);
});

test('main moved since the checkout: nothing is started', async () => {
  const posts = [];
  const call = async (path, opts) => {
    if (opts) return posts.push(path);
    if (path.startsWith('commits/')) return { sha: 'newer' };
    if (path.startsWith('actions/workflows/')) return { workflow_runs: [] };
    return path.startsWith('issues?') ? [] : { workflow_runs: [] };
  };
  const night = runner({ call, env: {}, wait: async () => {} });
  await assert.rejects(night.start('ci.yml', 'main', {}, 'h'), /main moved to newer/);
  assert.deepEqual(posts, []);
});
