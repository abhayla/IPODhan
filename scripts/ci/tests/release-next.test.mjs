// Requirement 14.2, from the table of cases in the PR body. Case numbers are the table's.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { alert, checkRef, checksFailed, checksLost, ciOnVersion, decide, givenUp, inHand, movesIn, newestRun, pickVersion, readRecord, recordBody, start } from '../release-next.mjs';

const READER = 'scraper/scripts/read_filing.py';
const PASS = 'Review: PASS @ abc1234';

// A throwaway repository whose pull requests are the ones the test landed, as GitHub would list them.
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'next-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-qb', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  const pulls = [];
  let n = 100;
  const commit = (file, msg, text = `${n}\n`) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
    git('add', '-A');
    git('commit', '-qm', msg);
    return git('rev-parse', 'HEAD');
  };
  const pull = (number, sha, body, mergeSha = sha) => pulls.push({ number, head: { sha }, body, merged_at: 'x', merge_commit_sha: mergeSha });
  const fix = (file, { body = PASS, subject } = {}) => {
    n += 1;
    const sha = commit(file ?? `web/f${n}.ts`, `${subject ?? `fix: change ${n}`} (#${n})`);
    pull(n, sha, body);
    return { n, sha };
  };
  // A squash-merged pull request that makes whatever `work` leaves in the tree.
  const squash = (subject, work) => {
    n += 1;
    work();
    git('add', '-A');
    git('commit', '-qm', `${subject} (#${n})`);
    const sha = git('rev-parse', 'HEAD');
    pull(n, sha, PASS);
    return { n, sha };
  };
  // A group merge: members land as ordinary commits under one merge commit of the group PR.
  const group = (number, members, body = PASS) => {
    git('checkout', '-qb', `g${number}`);
    const own = members.map((work) => work());
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', `Merge pull request #${number} from x/g${number}`, `g${number}`);
    pull(number, own.at(-1), `${body}\nGroup members: ${own.map((_, i) => `#${900 + number + i}`).join(' ')}`, git('rev-parse', 'HEAD'));
    own.forEach((sha, i) => pulls.push({ number: 900 + number + i, head: { sha }, body: '', merged_at: 'x', merge_commit_sha: null }));
    return git('rev-parse', 'HEAD');
  };
  const base = commit('web/base.ts', 'base');
  const pick = (prodSha = base) => pickVersion({ prodSha, head: git('rev-parse', 'HEAD'), pulls, cwd: dir });
  return { dir, git, commit, fix, squash, group, pull, pulls, base, pick };
}

const ids = (list) => list.map((f) => `#${f.n}`);
const stopped = (got, why) => {
  assert.equal(got.version, null);
  assert.equal(got.stopped, true);
  assert.match(got.blocked, why);
};

test('case 1: nothing that needs a release', () => {
  const r = repo();
  r.fix('scripts/ci/x.mjs');
  r.fix('docs/x.md');
  const got = r.pick();
  assert.deepEqual([got.version, got.fixes, got.blocked, got.stopped], [null, [], null, false]);
});

test('case 2: 1 to 10 fixes give one version with its list', () => {
  const r = repo();
  const a = r.fix();
  const b = r.fix();
  r.fix('scripts/ci/x.mjs');
  const got = r.pick();
  assert.equal(got.version, r.git('rev-parse', 'HEAD'));
  assert.deepEqual(got.fixes, ids([a, b]));
  assert.deepEqual(got.waiting, []);
});

test('case 3: more than 10: the version holds the first 10, the rest wait', () => {
  const r = repo();
  const all = Array.from({ length: 13 }, () => r.fix());
  const got = r.pick();
  assert.equal(got.version, all[9].sha);
  assert.deepEqual(got.waiting, ids(all.slice(10)));
});

test('case 4: a reader change mixed in is split, and goes alone when it is first', () => {
  const r = repo();
  const a = r.fix();
  const reader = r.fix(READER);
  const c = r.fix();
  const got = r.pick();
  assert.equal(got.version, a.sha);
  assert.deepEqual(got.waiting, ids([reader, c]));
  const next = r.pick(a.sha);
  assert.deepEqual([next.version, next.reader, next.fixes], [reader.sha, true, ids([reader])]);
});

test('case 5: one merge that cannot be split stops', () => {
  const r = repo();
  r.group(1, Array.from({ length: 11 }, (_, i) => () => r.commit(`web/m${i}.ts`, `m${i}`)));
  stopped(r.pick(), /11 fixes/);
});

test('case 9: a fix without a review line stops and is named; a group PR line covers its members', () => {
  const r = repo();
  r.group(1, [() => r.commit('web/m.ts', 'm')]);
  assert.equal(r.pick().stopped, false);
  const bad = r.fix(undefined, { body: 'no line here' });
  stopped(r.pick(), new RegExp(`no review line: #${bad.n}`));
});

test('cases 10 and 11: every take-out and put-back stops, and names its commits', () => {
  const words = [
    'Revert "fix: change 101"',
    'revert(scraper): take the advert reader change out of main',
    'reapply: the advert reader',
    'fix: this takes #101 out until release 4 is fixed',
    'fix: put PR 101 back',
    'fix: the reader change leaves the release',
    'fix: something\n\nThis reverts commit 0123456789012345678901234567890123456789.',
    'fix: something\n\nReverts abhayla/IPODhan#101',
    'fix: something\n\nwe reverted 41d9e61 here',
  ];
  for (const message of words) {
    const r = repo();
    r.fix();
    const sha = r.commit('web/z.ts', message);
    r.pull(200, sha, PASS);
    const got = r.pick();
    stopped(got, /take-out or put-back/);
    assert.ok(got.blocked.includes(sha.slice(0, 12)), message);
  }
  for (const message of ['fix: take the market maker out of stored figures', 'fix: put the back button first', 'docs: how to revert a release']) {
    assert.deepEqual(movesIn([{ sha: 'a'.repeat(40), message }]), [], message);
  }
});

// The four blocking cases of PR 2539's reviews. Each is a take-out, so each stops.
test('old block F3: a revert inside a group merge stops', () => {
  const r = repo();
  const bad = r.fix();
  r.group(1, [() => (r.git('revert', '--no-edit', bad.sha), r.git('rev-parse', 'HEAD'))]);
  stopped(r.pick(), /take-out/);
});

test('old block F8: a revert that says no readable target stops', () => {
  const r = repo();
  const bad = r.fix();
  r.squash('revert the broken one', () => rmSync(join(r.dir, `web/f${bad.n}.ts`)));
  stopped(r.pick(), /take-out/);
});

test('old block F9: a revert of a group merge stops', () => {
  const r = repo();
  const merge = r.group(1, [() => r.commit('web/m.ts', 'm')]);
  r.git('revert', '--no-edit', '-m', '1', merge);
  r.pull(300, r.git('rev-parse', 'HEAD'), PASS);
  stopped(r.pick(), /take-out/);
});

test('old block F11: one commit that takes a change out and adds its own code stops', () => {
  const r = repo();
  const bad = r.fix();
  r.squash('revert the broken one, add another', () => {
    rmSync(join(r.dir, `web/f${bad.n}.ts`));
    writeFileSync(join(r.dir, 'web/own.ts'), 'own\n');
  });
  stopped(r.pick(), /take-out/);
});

test('case 12: a commit no merged PR made stops, whatever number its subject claims', () => {
  const r = repo();
  r.fix();
  const direct = r.commit('web/d.ts', 'direct push');
  const claims = r.commit('web/e.ts', 'claims a number (#101)');
  const got = r.pick();
  stopped(got, /no merged pull request/);
  for (const sha of [direct, claims]) assert.ok(got.blocked.includes(sha.slice(0, 12)));
});

test('case 13: a silent take-out after the version is cut stops and names the file', () => {
  const r = repo();
  const bad = r.fix();
  Array.from({ length: 11 }, () => r.fix());
  r.squash('chore: tidy', () => rmSync(join(r.dir, `web/f${bad.n}.ts`)));
  stopped(r.pick(), new RegExp(`web/f${bad.n}\\.ts`));
});

test('case 14: a live cherry-pick is held by the version; a live commit not on main stops', () => {
  const r = repo();
  const a = r.fix();
  const b = r.fix();
  r.git('checkout', '-qb', 'rel', r.base);
  r.git('cherry-pick', '-x', b.sha);
  const prodSha = r.git('rev-parse', 'HEAD');
  r.git('checkout', '-q', 'main');
  assert.deepEqual(r.pick(prodSha).fixes, ids([a]));
  r.git('checkout', '-q', 'rel');
  r.commit('web/hot.ts', 'hotfix only on the release branch');
  const hot = r.git('rev-parse', 'HEAD');
  r.git('checkout', '-q', 'main');
  stopped(r.pick(hot), /not on main/);
});

const NOW = Date.parse('2026-12-31T06:00:00Z');
const quiet = { now: NOW, holds: [], proofRuns: [], branches: [], prodTime: NOW - 3_600_000, inProd: () => false };
const picked = { version: 'b'.repeat(40), fixes: ['#1'], reader: false, waiting: [], blocked: null, stopped: false };
const record = { number: 3, version: 'c'.repeat(40), started: null, fixes: ['#9'] };

test('case 6: a hold, a running release check or a cut branch means no second release', () => {
  assert.deepEqual(inHand(quiet), []);
  assert.match(inHand({ ...quiet, holds: [{ number: 7, created_at: new Date(NOW - 1000).toISOString(), body: '' }] })[0], /#7/);
  assert.match(inHand({ ...quiet, proofRuns: [{ name: 'Release brief abc', status: 'in_progress' }] })[0], /Release brief/);
  const branch = { name: 'release/prod-x', sha: 'a'.repeat(40), time: NOW };
  assert.match(inHand({ ...quiet, branches: [branch] })[0], /release\/prod-x/);
  assert.deepEqual(inHand({ ...quiet, branches: [branch], inProd: () => true }), []);
  assert.equal(decide({ record: null, reasons: ['held'], picked, ref: 'main' }).action, 'wait');
  const got = decide({ record, reasons: [], picked, ref: 'main' });
  assert.deepEqual([got.action, got.waiting, got.dispatch], ['wait', ['#1'], true]);
});

test('cases 7 and 8: CI on the version, judged as the release brief judges it', () => {
  const version = 'b'.repeat(40);
  const run = (status, conclusion) => ({ status, conclusion, head_sha: version, html_url: 'u' });
  const jobs = (red) => [{ steps: ['Build', 'Run Lighthouse CI Performance Tests', 'Run E2E tests', 'Run unit tests'].map((name) => ({ name, conclusion: name === red ? 'failure' : 'success' })) }];
  assert.equal(ciOnVersion({ run: null, version }), null);
  assert.equal(ciOnVersion({ run: run('completed', 'success'), jobs: jobs(), version }), null);
  assert.equal(ciOnVersion({ run: run('completed', 'failure'), jobs: jobs('Run E2E tests'), version }), null, 'old browser failures');
  assert.equal(ciOnVersion({ run: run('completed', 'failure'), jobs: jobs('Run unit tests'), version }).state, 'red');
  assert.equal(ciOnVersion({ run: run('in_progress', null), version }).state, 'unfinished');
  assert.equal(newestRun([{ id: 1, created_at: '2026-12-31T05:00:00Z' }, { id: 2, created_at: '2026-12-31T06:00:00Z' }]).id, 2);
});

test('a stop starts nothing, also for a release already recorded', () => {
  const stop = { ...picked, version: null, stopped: true, blocked: 'STOP: x', waiting: ['#1'], fixes: [] };
  assert.equal(decide({ record: null, reasons: [], picked: stop, ref: null }).action, 'none');
  assert.equal(decide({ record, reasons: [], picked: stop, ref: 'main' }).dispatch, false);
});

test('nothing in hand: a release starts', () => {
  assert.equal(decide({ record: null, reasons: [], picked, ref: 'main' }).action, 'start');
  assert.equal(decide({ record: null, reasons: [], picked, ref: 'main', gaveUp: 5 }).action, 'wait', 'case 15');
});

test('checks start only on a ref at exactly the version', () => {
  const v = 'b'.repeat(40);
  assert.equal(checkRef({ version: v, main: v, branches: [] }), 'main');
  assert.equal(checkRef({ version: v, main: 'd'.repeat(40), branches: [{ name: 'release/prod-x', sha: v }] }), 'release/prod-x');
  assert.equal(checkRef({ version: v, main: 'd'.repeat(40), branches: [] }), null);
});

test('the record holds the list and the release row text, and reads back', () => {
  const body = recordBody({ version: picked.version, fixes: ['#1', '#2'], waiting: ['#3'], reader: false, started: null });
  assert.deepEqual(readRecord({ number: 4, body }), { number: 4, version: picked.version, fixes: ['#1', '#2'], reader: false, started: null });
  assert.match(body, /Release row text: version b{12}, 2 fix\(es\): #1, #2/);
});

function fakeGitHub(open = []) {
  const writes = [];
  const api = async (path, { method = 'GET', body } = {}) => {
    if (method === 'GET') return open;
    writes.push({ method, path, body });
    return { number: 11 };
  };
  return { writes, api, say: () => {} };
}

test('a start writes the record first, then starts stage 1 and nothing else; no ref starts nothing', async () => {
  const gh = fakeGitHub();
  await start(picked, { ...gh, ref: 'main', now: NOW });
  assert.deepEqual(gh.writes.map((w) => w.path), ['issues', 'actions/workflows/release-brief.yml/dispatches', 'issues/11']);
  assert.equal(gh.writes[1].body.inputs.stage, '1');
  const none = fakeGitHub();
  await start(picked, { ...none, ref: null, now: NOW });
  assert.deepEqual(none.writes.map((w) => w.path), ['issues']);
});

test('one alert per fault', async () => {
  const gh = fakeGitHub([{ number: 2, title: 't' }]);
  await alert('t', 'b', gh);
  assert.deepEqual(gh.writes, []);
  await alert('u', 'b', gh);
  assert.equal(gh.writes.length, 1);
});

test('case 16: failed or never-built checks', () => {
  const at = { version: 'b'.repeat(40), started: new Date(NOW).toISOString() };
  const run = { display_title: `Release brief ${at.version}`, created_at: at.started, status: 'completed', conclusion: 'failure', artifacts: 1 };
  assert.equal(checksFailed({ ...at, runs: [run] }), run);
  assert.equal(checksLost({ ...at, runs: [run], now: NOW }), false);
  assert.equal(checksLost({ ...at, runs: [{ ...run, artifacts: 0 }], now: NOW }), true);
  assert.equal(checksLost({ ...at, runs: [], now: NOW + 31 * 60_000 }), true);
  assert.equal(givenUp([{ number: 6, body: 'fixes: #1, #2\n' }], ['#1', '#2']), 6);
  assert.equal(givenUp([], ['#1']), null);
});
