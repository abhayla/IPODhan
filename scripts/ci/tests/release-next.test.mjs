// Requirement 14.2: waiting fixes start one release. Each case builds its own repository.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { checkRef, checksLost, decide, givenUp, inHand, pickVersion, readRecord, recordBody, start, takeouts } from '../release-next.mjs';

const NOW = Date.parse('2026-12-31T06:00:00Z');
const READER = 'scraper/scripts/read_filing.py';

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'next-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-qb', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  let n = 100;
  const commit = (file, msg, text = `${n}\n`) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
    git('add', file);
    git('commit', '-qm', msg);
    return git('rev-parse', 'HEAD');
  };
  const fix = (file = `web/f${n + 1}.ts`) => {
    n += 1;
    return { n, sha: commit(file, `fix: change ${n} (#${n})`) };
  };
  return { dir, git, commit, fix, base: commit('web/base.ts', 'base') };
}

const pick = (r) => pickVersion({ prodSha: r.base, head: r.git('rev-parse', 'HEAD'), pulls: [], cwd: r.dir });

test('waiting fixes produce one version with its list; documents, tests and checks do not count', () => {
  const r = repo();
  const a = r.fix();
  const b = r.fix();
  r.fix('scripts/ci/x.mjs');
  r.fix('docs/x.md');
  const head = r.git('rev-parse', 'HEAD');
  const got = pick(r);
  assert.equal(got.version, head);
  assert.deepEqual(got.fixes, [`#${a.n}`, `#${b.n}`]);
  assert.deepEqual(got.waiting, []);
});

test('nothing that needs a release: no version', () => {
  const r = repo();
  r.fix('scripts/ci/x.mjs');
  const got = pick(r);
  assert.equal(got.version, null);
  assert.deepEqual(got.fixes, []);
  assert.equal(got.blocked, null);
});

test('more than 10 fixes: the version is an earlier commit on main that holds 10, the rest wait', () => {
  const r = repo();
  const all = Array.from({ length: 13 }, () => r.fix());
  const got = pick(r);
  assert.equal(got.version, all[9].sha);
  assert.equal(got.fixes.length, 10);
  assert.deepEqual(got.waiting, all.slice(10).map((f) => `#${f.n}`));
});

test('a document reader change goes alone: the fixes before it go first', () => {
  const r = repo();
  const a = r.fix();
  const reader = r.fix(READER);
  const c = r.fix();
  const got = pick(r);
  assert.equal(got.version, a.sha);
  assert.equal(got.reader, false);
  assert.deepEqual(got.waiting, [`#${reader.n}`, `#${c.n}`]);
});

test('a document reader change that is first is a release of its own', () => {
  const r = repo();
  const reader = r.fix(READER);
  r.fix();
  const got = pick(r);
  assert.equal(got.version, reader.sha);
  assert.equal(got.reader, true);
});

test('a change main has taken out again never ships without its revert', () => {
  const r = repo();
  const a = r.fix();
  const bad = r.fix();
  Array.from({ length: 2 }, () => r.fix());
  r.git('revert', '--no-edit', bad.sha);
  const got = pick(r);
  assert.equal(got.version, r.git('rev-parse', 'HEAD'));
  assert.ok(got.fixes.includes(`#${a.n}`) && !got.fixes.includes(`#${bad.n}`));
});

test('when the revert is beyond the limit, the version stops before the taken-out change', () => {
  const r = repo();
  const a = r.fix();
  const bad = r.fix();
  Array.from({ length: 11 }, () => r.fix());
  r.git('revert', '--no-edit', bad.sha);
  r.fix(READER);
  const got = pick(r);
  assert.ok(got.fixes.length <= 10);
  // Either both the change and its revert are in, or neither is.
  assert.ok(got.version === a.sha, `version ${got.version} carries a change main took out`);
});

test('a live version that is not on main: the version must hold every change that is live', () => {
  const r = repo();
  const a = r.fix();
  const b = r.fix();
  r.git('checkout', '-qb', 'rel', r.base);
  r.git('cherry-pick', '-x', b.sha);
  const prodSha = r.git('rev-parse', 'HEAD');
  r.git('checkout', '-q', 'main');
  const got = pickVersion({ prodSha, head: b.sha, pulls: [], cwd: r.dir });
  assert.equal(got.version, b.sha);
  assert.deepEqual(got.fixes, [`#${a.n}`]);
});

test('a live change that main does not hold blocks every version', () => {
  const r = repo();
  r.fix();
  const head = r.git('rev-parse', 'HEAD');
  r.git('checkout', '-qb', 'rel', r.base);
  r.commit('web/hot.ts', 'hotfix only on the release branch');
  const got = pickVersion({ prodSha: r.git('rev-parse', 'HEAD'), head, pulls: [], cwd: r.dir });
  assert.equal(got.version, null);
  assert.match(got.blocked, /not on main/);
});

const quiet = { now: NOW, holds: [], proofRuns: [], branches: [], prodTime: NOW - 3_600_000, inProd: () => false };

test('a release in hand: a test-site hold, a running release check, or a newer release branch not yet live', () => {
  assert.deepEqual(inHand(quiet), []);
  const hold = { number: 7, created_at: new Date(NOW - 1000).toISOString(), body: '' };
  assert.match(inHand({ ...quiet, holds: [hold] })[0], /#7/);
  const run = { name: 'Release brief abc', status: 'in_progress', html_url: 'u' };
  assert.match(inHand({ ...quiet, proofRuns: [run] })[0], /Release brief/);
  assert.deepEqual(inHand({ ...quiet, proofRuns: [{ ...run, status: 'completed' }] }), []);
  const branch = { name: 'release/prod-2026-12-31c', sha: 'a'.repeat(40), time: NOW };
  assert.match(inHand({ ...quiet, branches: [branch] })[0], /release\/prod-2026-12-31c/);
  assert.deepEqual(inHand({ ...quiet, branches: [{ ...branch, time: NOW - 7_200_000 }] }), [], 'older than what is live');
  assert.deepEqual(inHand({ ...quiet, branches: [branch], inProd: () => true }), [], 'already live');
});

const picked = { version: 'b'.repeat(40), fixes: ['#1'], reader: false, waiting: [], blocked: null };

test('while one release is being prepared or stopped, no second one starts and the list says what waits', () => {
  const record = { number: 3, version: 'c'.repeat(40), started: '2026-12-31T05:00:00Z', fixes: ['#9'] };
  const got = decide({ record, reasons: [], picked: { ...picked, waiting: ['#2'] }, ref: 'main' });
  assert.equal(got.action, 'wait');
  assert.deepEqual(got.waiting, ['#1', '#2'].filter((n) => !record.fixes.includes(n)));
  assert.equal(decide({ record: null, reasons: ['issue #7 holds staging'], picked, ref: 'main' }).action, 'wait');
});

test('nothing in hand: a release starts; nothing waiting starts nothing', () => {
  assert.equal(decide({ record: null, reasons: [], picked, ref: 'main' }).action, 'start');
  assert.equal(decide({ record: null, reasons: [], picked: { ...picked, version: null, fixes: [] }, ref: null }).action, 'none');
});

test('checks start only on a ref at exactly the version', () => {
  const v = 'b'.repeat(40);
  assert.equal(checkRef({ version: v, main: v, branches: [] }), 'main');
  assert.equal(checkRef({ version: v, main: 'd'.repeat(40), branches: [{ name: 'release/prod-x', sha: v }] }), 'release/prod-x');
  assert.equal(checkRef({ version: v, main: 'd'.repeat(40), branches: [] }), null);
});

test('the record reads back what it wrote', () => {
  const body = recordBody({ version: picked.version, fixes: ['#1', 'commit abcdef123456'], waiting: ['#2'], reader: false, started: null });
  assert.deepEqual(readRecord({ number: 4, body }), { number: 4, version: picked.version, fixes: ['#1', 'commit abcdef123456'], reader: false, started: null });
  assert.match(body, /release\/prod-/);
});

function fakeGitHub(open = []) {
  const writes = [];
  const api = async (path, options = {}) => {
    if (!options.method) return open;
    writes.push([options.method, path, options.body]);
    return { number: 11 };
  };
  return { writes, api };
}

test('a start writes one record and starts only the stage 1 check: nothing is deployed', async () => {
  const { writes, api } = fakeGitHub();
  await start({ action: 'start', ...picked }, { api, ref: 'main', now: NOW, say: () => {} });
  const paths = writes.map((w) => w[1]);
  assert.deepEqual(paths.filter((p) => p.includes('dispatches')), ['actions/workflows/release-brief.yml/dispatches']);
  assert.deepEqual(writes.find((w) => w[1].includes('dispatches'))[2], { ref: 'main', inputs: { candidate: picked.version, ref: 'main', stage: '1' } });
  assert.ok(writes.some((w) => w[1] === 'issues' && w[2].labels.includes('release-preparing')));
});

test('a start with no ref at the version keeps the record and dispatches nothing', async () => {
  const { writes, api } = fakeGitHub();
  await start({ action: 'start', ...picked }, { api, ref: null, now: NOW, say: () => {} });
  assert.equal(writes.filter((w) => w[1].includes('dispatches')).length, 0);
});

test('the workflow runs it with no deploy step and no new write permission', () => {
  const yml = readFileSync('.github/workflows/staging-auto.yml', 'utf8');
  const job = yml.slice(yml.indexOf('\n  release:'), yml.indexOf('\n  watch:'));
  assert.match(job, /release-next\.mjs/);
  assert.doesNotMatch(job, /deploy|contents: write/);
});

const revertAs = (r, sha, message) => {
  r.git('revert', '--no-commit', sha);
  r.git('commit', '-qm', message);
  return r.git('rev-parse', 'HEAD');
};

test('a take-out written by PR number and short sha stops the version before the change', () => {
  const r = repo();
  const a = r.fix();
  const bad = r.fix();
  Array.from({ length: 11 }, () => r.fix());
  revertAs(r, bad.sha, `fix: unwire it (#900)\n\nReverts the code of #${bad.n} (${bad.sha.slice(0, 12)}).`);
  r.fix(READER);
  assert.equal(pick(r).version, a.sha);
});

test('a revert whose target cannot be told: no version stops short of it', () => {
  const r = repo();
  const all = Array.from({ length: 3 }, () => r.fix());
  revertAs(r, all[1].sha, 'revert: undo the last change');
  const got = pick(r);
  assert.equal(got.version, r.git('rev-parse', 'HEAD'));
});

test('a take-out that was put back does not hold the version back for ever', () => {
  const r = repo();
  r.fix();
  const bad = r.fix();
  const out = revertAs(r, bad.sha, `revert: take #${bad.n} out\n\nThis reverts commit ${bad.sha}.`);
  const more = Array.from({ length: 11 }, () => r.fix());
  revertAs(r, out, `Reapply\n\nThis reverts commit ${out}.`);
  const got = pick(r);
  assert.equal(got.version, more[8].sha);
});

test('a given-up release is not started again with the same fixes', () => {
  const closed = [{ number: 5, body: recordBody({ version: 'c'.repeat(40), fixes: ['#1'], waiting: [], reader: false, started: null }) }];
  assert.equal(givenUp(closed, ['#1']), 5);
  assert.equal(givenUp(closed, ['#1', '#2']), null);
  assert.match(decide({ record: null, reasons: [], picked, ref: 'main', gaveUp: 5 }).why, /#5/);
});

test('checks that were never built are started again', () => {
  const run = { display_title: `Release brief ${picked.version}`, status: 'completed', created_at: '2026-12-31T05:00:00Z', artifacts: 0 };
  const at = { version: picked.version, started: '2026-12-31T05:00:00Z', now: NOW };
  assert.equal(checksLost({ ...at, runs: [run] }), true);
  assert.equal(checksLost({ ...at, runs: [{ ...run, artifacts: 1 }] }), false);
  assert.equal(checksLost({ ...at, runs: [{ ...run, status: 'in_progress' }] }), false);
  assert.equal(checksLost({ ...at, runs: [] }), true);
  assert.equal(checksLost({ ...at, runs: [], now: Date.parse(at.started) + 60_000 }), false);
});

test('a revert inside a group merge is read, and the version stops before the change it takes out', () => {
  const r = repo();
  const a = r.fix();
  const bad = r.fix();
  Array.from({ length: 11 }, () => r.fix());
  r.git('checkout', '-qb', 'member');
  r.git('revert', '--no-edit', bad.sha);
  r.git('checkout', '-q', 'main');
  r.git('merge', '-q', '--no-ff', '-m', 'Merge pull request #950 from x/group', 'member');
  assert.equal(pick(r).version, a.sha);
});

test('a take-out naming a pull request nobody can find binds as unknown; one already live binds nothing', () => {
  const r = repo();
  r.fix();
  const unit = () => ({ sha: r.git('rev-parse', 'HEAD') });
  r.commit('web/x.ts', 'fix: x (#700)\n\nReverts the code of #999999.');
  assert.deepEqual(takeouts({ prodSha: r.base, head: unit().sha, pulls: [], cwd: r.dir }).map((t) => t.on), [null]);
  const live = r.fix();
  r.commit('web/y.ts', `fix: y (#701)\n\nReverts the code of #${live.n}.`);
  const got = takeouts({ prodSha: live.sha, head: unit().sha, pulls: [], cwd: r.dir });
  assert.deepEqual(got, []);
});

test('a normal change whose body starts a line with Revert is not a take-out', () => {
  const r = repo();
  r.fix();
  r.commit('web/x.ts', 'fix: x (#700)\n\nRevert this PR to roll back.');
  assert.deepEqual(takeouts({ prodSha: r.base, head: r.git('rev-parse', 'HEAD'), pulls: [], cwd: r.dir }), []);
});

// Every way a fix gets onto main or off it, in one table. Each fix owns one file, so "the version holds a file main
// no longer holds" is a change shipped that main had taken out.
const WAYS = ['squash', 'merge', 'group'];

function world() {
  const r = repo();
  const pulls = [];
  let n = 500;
  const branch = (name, from) => r.git('checkout', '-qb', name, from);
  const pull = (number, head, body = '') => pulls.push({ number, head: { sha: head }, body, merged_at: 'x', merge_commit_sha: null });
  // Puts `work` (a function that commits) onto main the given way; returns {pr, sha: main's new commit, own: its commit}.
  const land = (way, work) => {
    n += 1;
    const pr = n;
    if (way === 'squash') {
      const own = work(pr, ` (#${pr})`);
      return { pr, sha: own, own };
    }
    branch(`m${pr}`, 'main');
    const own = work(pr, '');
    pull(pr, own);
    if (way === 'group') {
      const group = pr + 1000;
      branch(`g${group}`, 'main');
      r.git('merge', '-q', '--no-ff', '-m', `merge #${pr}`, `m${pr}`);
      pull(group, r.git('rev-parse', 'HEAD'), `Group members: #${pr}`);
      r.git('checkout', '-q', 'main');
      r.git('merge', '-q', '--no-ff', '-m', `Merge pull request #${group} from x/g${group}`, `g${group}`);
    } else {
      r.git('checkout', '-q', 'main');
      r.git('merge', '-q', '--no-ff', '-m', `Merge pull request #${pr} from x/m${pr}`, `m${pr}`);
    }
    return { pr, sha: r.git('rev-parse', 'HEAD'), own };
  };
  const add = (way) => land(way, (pr, tail) => r.commit(`web/p${pr}.ts`, `fix: change ${pr}${tail}`));
  const revert = (way, target) => land(way, (pr, tail) => {
    const merge = r.git('show', '-s', '--format=%P', target).includes(' ');
    r.git('revert', '--no-commit', ...(merge ? ['-m', '1'] : []), target);
    r.git('commit', '-qm', `revert: take it out${tail}\n\nThis reverts commit ${target}.`);
    return r.git('rev-parse', 'HEAD');
  });
  const pickAll = () => pickVersion({ prodSha: r.base, head: r.git('rev-parse', 'HEAD'), pulls, cwd: r.dir });
  const filesAt = (sha) => r.git('ls-tree', '-r', '--name-only', sha).split('\n');
  return { r, add, revert, pickAll, filesAt };
}

for (const on of WAYS) {
  for (const off of WAYS) {
    for (const back of [null, ...WAYS]) {
      const name = `on by ${on}, out by ${off}${back ? `, put back by ${back}` : ''}`;
      test(`table: ${name}`, () => {
        const w = world();
        const first = w.add('squash');
        const bad = w.add(on);
        // Off main right after it (put-back rows: the case of #2529, out by #2533, back by #2534), or 11 fixes later.
        const taken = back ? w.revert(off, bad.sha) : null;
        const later = Array.from({ length: 11 }, () => w.add('squash'));
        const out = taken ?? w.revert(off, bad.sha);
        const returned = back ? w.revert(back, out.own) : null;
        const got = w.pickAll();
        assert.equal(got.blocked, null);
        assert.ok(got.fixes.length >= 1 && got.fixes.length <= 10, `${got.fixes.length} fixes`);
        const atHead = w.filesAt('HEAD');
        assert.deepEqual(w.filesAt(got.version).filter((f) => !atHead.includes(f)), [], 'the version ships a change main took out');
        // Without a put-back only the fix before the taken-out change can go; with one, ten fixes beside the pair.
        assert.equal(got.version, back ? later[8].sha : first.sha);
        if (returned) assert.ok(got.waiting.length > 0);
      });
    }
  }
}
