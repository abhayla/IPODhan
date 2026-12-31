import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { activeHold, freeHold, guard, recordStage1, stage1Refusal, stagingDue, PROOF_WORKFLOWS, STAGE1_LABEL } from '../deploy/staging-due.mjs';

const NOW = Date.parse('2026-12-27T12:00:00Z');
const HEAD = 'a'.repeat(40);
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const BASE = {
  head: HEAD, headAt: ago(21), served: 'b'.repeat(40), builtAt: ago(60), offMain: false, onProd: null, changed: ['scraper/src/index.ts'],
  deployRuns: [], proofRuns: [], holds: [], liveRun: false, load: 0.4, cpuCount: 2, now: NOW,
};
const due = (over) => stagingDue({ ...BASE, ...over });

test('due when main is quiet, staging is behind and nothing is in the way', () => {
  assert.equal(due({}).due, true, due({}).why);
});

test('an unreadable staging sha deploys nothing: it may be a release candidate', () => {
  const got = due({ served: null, offMain: null, changed: null });
  assert.equal(got.due, false);
  assert.equal(got.undecided, true);
});

const hold = (number, body, openedMinAgo = 30) => ({ number, body, created_at: ago(openedMinAgo) });

test('hold on: a release thread holds the site until its time', () => {
  const got = due({ holds: [hold(3, `release 5 proof\nuntil: ${ago(-30)}`)] });
  assert.equal(got.due, false);
  assert.match(got.why, /#3 holds staging until .* IST/);
});

test('hold expired: the update goes on', () => {
  assert.equal(due({ holds: [hold(3, `until: ${ago(1)}`)] }).due, true);
});

test('a live data run holds the update', () => {
  assert.match(due({ liveRun: true }).why, /data run is live/);
});

test('two merges within 10 minutes give one update, 10 minutes after the second', () => {
  const first = NOW - 30 * 60_000;
  const second = first + 8 * 60_000;
  const at = (now, headAt) => due({ now, headAt: new Date(headAt).toISOString() }).due;
  assert.equal(at(second - 60_000, first), false, '7 min after the first merge');
  assert.equal(at(first + 12 * 60_000, second), false, '12 min after the first, 4 after the second');
  assert.equal(at(second + 10 * 60_000, second), true);
});

test('a release candidate built beside main is not replaced, with no hold set', () => {
  assert.match(due({ offMain: true, onProd: false }).why, /release candidate/);
  assert.equal(due({ offMain: true, onProd: null }).due, false, 'production unreadable');
  assert.equal(due({ offMain: true, onProd: true }).due, true, 'the release is live');
  assert.equal(due({ offMain: true, onProd: false, builtAt: ago(24 * 60 + 1) }).due, true, 'the 24 h limit');
  assert.equal(due({ offMain: true, onProd: false, builtAt: undefined }).undecided, true);
  assert.equal(due({ offMain: null }).undecided, true);
});

test('the workflow guard ignores quiet time and load but keeps hold, proof and candidate', () => {
  assert.equal(guard({ ...BASE }), null);
  assert.match(guard({ ...BASE, holds: [hold(4, `until: ${ago(-5)}`)] }).why, /#4/);
  assert.match(guard({ ...BASE, proofRuns: [{ status: 'queued', name: 'Release brief' }] }).why, /release check/);
  assert.match(guard({ ...BASE, offMain: true, onProd: false }).why, /candidate/);
});

test('each reason holds the deploy and names itself', () => {
  const cases = [
    [{ served: HEAD.slice(0, 12) }, /already serves/],
    [{ changed: ['docs/a.md', 'README.md'] }, /only documents/],
    [{ headAt: ago(9) }, /10 quiet minutes/],
    [{ headAt: 'not a time' }, /quiet minutes/],
    [{ proofRuns: [{ status: 'in_progress', name: 'Release brief' }] }, /release check running/],
    [{ liveRun: null }, /cannot tell/],
    [{ deployRuns: [{ status: 'queued' }] }, /queued or running/],
    [{ load: 2 }, /box load/],
  ];
  for (const [over, why] of cases) {
    const got = due(over);
    assert.equal(got.due, false, JSON.stringify(over));
    assert.match(got.why, why);
  }
});

test('a head that already ran a deploy waits 10 minutes, and two runs stop the retries, whatever they concluded', () => {
  const ran = (min, conclusion = 'failure') => ({ head_sha: HEAD, head_branch: 'main', status: 'completed', conclusion, updated_at: ago(min) });
  for (const c of ['failure', 'timed_out', 'cancelled', 'success']) {
    assert.equal(due({ deployRuns: [ran(9, c)] }).due, false, c);
    assert.match(due({ deployRuns: [ran(90, c), ran(200, c)] }).why, /2 deploys/, c);
  }
  assert.equal(due({ deployRuns: [ran(90)] }).due, true);
  assert.equal(due({ deployRuns: [{ ...ran(5), head_sha: 'c'.repeat(40) }] }).due, true);
  assert.equal(due({ deployRuns: [{ ...ran(5), head_branch: 'release/prod-2026-12-27' }] }).due, true, 'a prod deploy is not a staging try');
});

test('every hold ends by a time limit: 24 h from when it was opened', () => {
  assert.match(activeHold([hold(2, 'until: 17:00 IST')], NOW), /no readable/);
  assert.equal(activeHold([hold(2, 'until: 17:00 IST', 24 * 60 + 1)], NOW), null);
  assert.equal(activeHold([hold(3, '', 24 * 60 + 1)], NOW), null);
  assert.equal(activeHold([hold(4, 'until: 2030-01-01T00:00Z', 24 * 60 + 1)], NOW), null, 'a far until is cut to 24 h');
  assert.match(activeHold([hold(5, 'until: 2026-12-27 23:00+05:30')], NOW), /holds staging/);
  assert.match(activeHold([hold(7, 'until: 2026-12-27T24:30+05:30')], NOW), /no readable/, 'an impossible time keeps the hold');
  assert.match(activeHold([hold(8, 'until: 2026-12-32T10:00Z')], NOW), /holds staging/);
  assert.match(activeHold([{ number: 6, body: '' }], NOW), /cannot be read/);
});

test('every workflow a release proof runs is on the watch list', () => {
  for (const w of ['release-brief.yml', 'reference-diff-guard.yml', 'audit-readings.yml', 'scraper-run-now.yml']) {
    assert.ok(PROOF_WORKFLOWS.includes(w), w);
  }
});

const CAND = 'c'.repeat(40);
// The GitHub API as far as the records go: an issue list per label.
function github(issues = [], author = 'OWNER') {
  const call = async (path, { method = 'GET', body } = {}) => {
    if (method === 'POST' && path === 'issues') {
      issues.push({ number: issues.length + 1, state: 'open', author_association: author, ...body });
      return issues.at(-1);
    }
    if (method === 'PATCH') return Object.assign(issues[Number(path.split('/')[1]) - 1], body);
    if (method === 'POST') return {};
    const label = /labels=([^&]+)/.exec(path)[1];
    const state = /state=([^&]+)/.exec(path)[1];
    return issues.filter((i) => i.labels.includes(label) && (state === 'all' || i.state === state));
  };
  return { call, issues };
}

test('the test site refuses a version with no stage 1 pass, another version\'s pass, or records it cannot read', async () => {
  const gh = github();
  assert.match(await stage1Refusal(gh.call, CAND), /no finished stage 1 pass/);
  await recordStage1(gh.call, HEAD);
  assert.match(await stage1Refusal(gh.call, CAND), /no finished stage 1 pass/);
  assert.match(await stage1Refusal(async () => { throw new Error('GitHub 502'); }, CAND), /cannot be read .*502/);
  assert.match(await stage1Refusal(async () => ({ message: 'no' }), CAND), /cannot be read/);
  await recordStage1(gh.call, CAND);
  assert.equal(await stage1Refusal(gh.call, CAND), null);
});

test('a stage 1 record counts only from an account with write access, for exactly this version', async () => {
  const record = (author_association, body) => github([{ number: 1, state: 'closed', labels: [STAGE1_LABEL], author_association, body }]).call;
  for (const stranger of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', undefined]) {
    assert.match(await stage1Refusal(record(stranger, `sha: ${CAND}`), CAND), /no finished stage 1 pass/, String(stranger));
  }
  for (const writer of ['OWNER', 'MEMBER', 'COLLABORATOR']) assert.equal(await stage1Refusal(record(writer, `sha: ${CAND}`), CAND), null, writer);
  assert.match(await stage1Refusal(record('OWNER', `sha: ${CAND.slice(0, 12)}`), CAND), /no finished stage 1 pass/, 'a short sha');
});

test('a stage 1 pass is one closed issue, written once, with no tracker text', async () => {
  const gh = github();
  await recordStage1(gh.call, CAND);
  await recordStage1(gh.call, CAND);
  assert.equal(gh.issues.length, 1);
  assert.deepEqual([gh.issues[0].state, gh.issues[0].labels, gh.issues[0].body], ['closed', [STAGE1_LABEL], `sha: ${CAND}`]);
});

test('review GO closes the automatic hold of that version only', async () => {
  const gh = github([
    { number: 1, state: 'open', labels: ['staging-hold'], body: `auto-sha: ${CAND}` },
    { number: 2, state: 'open', labels: ['staging-hold'], body: `auto-sha: ${HEAD}` },
    { number: 3, state: 'open', labels: ['staging-hold'], body: 'until: x' },
  ]);
  await freeHold(gh.call, CAND);
  assert.deepEqual(gh.issues.map((i) => i.state), ['closed', 'open', 'open']);
});

test('after GO or a release given up, main takes the test site; until then the candidate is kept', () => {
  const candidate = { offMain: true, onProd: false };
  assert.match(due(candidate).why, /release candidate/);
  assert.equal(due({ ...candidate, released: true }).due, true);
  assert.equal(due({ ...candidate, released: true, holds: [hold(9, '')] }).due, false, 'an open hold still wins');
});

test('the ref is looked up once: the check and the deploy get the same full id, whatever moves in between', () => {
  const yml = readFileSync(new URL('../../.github/workflows/deploy-linux.yml', import.meta.url), 'utf8');
  const script = /- name: Look the ref up once[\s\S]*?run: \|\n((?: {10}.*\n)+)/.exec(yml)?.[1];
  assert.ok(script, 'the lookup step is there');
  const checks = "DEPLOY_REF: ${{ (inputs.ref != '' && inputs.ref != 'main') && steps.target.outputs.sha || inputs.ref }}";
  assert.equal(yml.split(checks).length - 1, 2, 'the stage 1 check and the hold read the looked-up id');
  assert.ok(yml.includes('DEPLOY_REF: ${{ needs.decide.outputs.target_sha || inputs.ref }}'), 'the deploy reads it too');
  assert.ok(yml.includes('target_sha: ${{ steps.target.outputs.sha }}'));

  const dir = mkdtempSync(join(tmpdir(), 'ref-once-'));
  try {
    const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim();
    const commit = (msg) => (git('commit', '-q', '--allow-empty', '-m', msg), git('rev-parse', 'HEAD'));
    git('init', '-q');
    const stale = commit('a stale local branch');
    git('branch', 'rel', stale);
    const pushed = commit('what the branch is now');
    git('update-ref', 'refs/remotes/origin/rel', pushed);
    const look = (REF) => {
      const out = join(dir, 'out');
      rmSync(out, { force: true });
      execFileSync('bash', ['-c', script], { cwd: dir, env: { ...process.env, REF, GITHUB_SHA: stale, GITHUB_OUTPUT: out } });
      return /^sha=(\w+)$/m.exec(readFileSync(out, 'utf8'))[1];
    };
    assert.equal(look('rel'), pushed, 'the pushed branch, not the stale local one');
    assert.equal(look(stale), stale, 'a full id is itself');
    assert.equal(look(''), stale, 'no ref: the commit the run started on');
    assert.throws(() => look('no-such-ref'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
