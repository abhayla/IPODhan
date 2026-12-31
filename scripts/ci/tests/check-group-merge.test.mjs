import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { judge, waitingPrs, singleMergeReason, groupMembers, holdReason, ALONE_FROM } from '../check-group-merge.mjs';

const sha = (n) => `${n}`.padStart(40, 'a');
const pr = (number, body = `Review: PASS @ ${sha(number).slice(0, 12)}`, extra = {}) =>
  ({ number, body, state: 'open', head: { sha: sha(number) }, base: { ref: 'main' }, ...extra });
const gateRun = { id: 9, path: '.github/workflows/pr-gate.yml', status: 'completed', conclusion: 'success' };

const api = ({ open = [], status = 'ahead', runs = [gateRun], jobs = [{ name: 'unit', conclusion: 'success' }], files = ['scripts/a.mjs'], pulls = {} } = {}) => ({
  pull: async (n) => pulls[n] ?? open.find((p) => p.number === n) ?? pr(n),
  openPrs: async () => open,
  compare: async (base) => (typeof status === 'function' ? status(base) : status),
  files: async () => files,
  runs: async () => runs,
  jobs: async () => jobs,
  pause: async () => {},
});

test('single PR passes while fewer than three reviewed PRs wait', async () => {
  assert.equal(await judge(1, api({ open: [pr(1), pr(2), pr(3, 'no review yet')] })), null);
});

test('single PR fails once three reviewed PRs wait, with what to do', async () => {
  const msg = await judge(1, api({ open: [pr(1), pr(2), pr(3)] }));
  assert.match(msg, /3 reviewed PRs are waiting \(#1, #2, #3\)/);
  assert.match(msg, /group PR of 3 to 6.*Single merge: <reason>, approved by coordinator/);
});

test('coordinator-approved single merge passes; a reason without the approval does not', async () => {
  const open = [pr(1), pr(2), pr(3), pr(4)];
  const approved = pr(1, 'Single merge: for the 07:00 train, approved by coordinator');
  assert.equal(await judge(1, api({ open, pulls: { 1: approved } })), null);
  assert.equal(singleMergeReason('Single merge: for the 07:00 train'), null);
  assert.equal(singleMergeReason('<!-- Single merge: x, approved by coordinator -->'), null);
  assert.equal(singleMergeReason('```\nSingle merge: x, approved by coordinator\n```'), null);
});

const groupBody = (n, list) => `Group members: ${list}\nReview: PASS @ ${sha(n).slice(0, 12)}`;

test('a PR listed by an open group may not merge alone, however few others wait', async () => {
  for (const extra of [{}, { draft: true }]) {
    const open = [pr(1), pr(2), pr(3), pr(9, groupBody(9, '#1, #2, #3'), extra)];
    assert.match(await judge(1, api({ open })), /#1 is listed in group PR #9/);
  }
  assert.match(await judge(1, api({ open: [pr(1), pr(9, 'Group members: #1')] })), /listed in group PR #9/);
  const approved = pr(1, 'Single merge: x, approved by coordinator');
  assert.equal(await judge(1, api({ open: [approved, pr(9, groupBody(9, '#1, #2, #3'))], pulls: { 1: approved } })), null);
});

test('only a ready, reviewed group of valid size takes its members out of the count', async () => {
  const open = (group) => [pr(1), pr(2), pr(3), pr(4), group];
  assert.equal(await judge(4, api({ open: open(pr(9, groupBody(9, '#1, #2, #3'))) })), null);
  for (const bad of [
    pr(9, groupBody(9, '#1, #2, #3'), { draft: true }),
    pr(9, 'Group members: #1, #2, #3'),
    pr(9, groupBody(9, '#1, #2')),
  ]) assert.match(await judge(4, api({ open: open(bad) })), /reviewed PRs are waiting/);
});

test('a merge state GitHub has not worked out yet is read again', async () => {
  const open = [pr(1), pr(2), pr(3)];
  let reads = 0;
  const stub = api({ open });
  stub.pull = async (n) => (n === 3 && ++reads > 1 ? pr(3, undefined, { mergeable: false }) : pr(n, undefined, { mergeable: n === 3 ? null : true }));
  assert.equal(await judge(1, stub), null);
  assert.equal(reads, 2);
});

test('a group set to squash is refused: its members would stay open', async () => {
  const squash = { ...group(), auto_merge: { merge_method: 'squash' } };
  assert.match(await judge(9, withGroup({ pulls: { 9: squash } })), /merge commit/);
  assert.equal(await judge(9, withGroup({ pulls: { 9: { ...group(), auto_merge: { merge_method: 'merge' } } } })), null);
});

test('stale review, grouped members and approved singles are not counted as waiting', () => {
  const stale = pr(5, 'Review: PASS @ bbbbbbbbbbbb');
  const group = pr(9, groupBody(9, '#1, #2, #3'));
  const alone = pr(4, `Review: PASS @ ${sha(4).slice(0, 12)}\nSingle merge: x, approved by coordinator`);
  assert.deepEqual(waitingPrs([pr(1), pr(2), pr(3), stale, group, alone, pr(6)]), [6]);
});

test('drafts and conflicting PRs are not waiting; an unknown merge state is', async () => {
  const draft = pr(3, undefined, { draft: true });
  assert.equal(await judge(1, api({ open: [pr(1), pr(2), draft] })), null);
  const open = [pr(1), pr(2), pr(3)];
  assert.equal(await judge(1, api({ open, pulls: { 3: pr(3, undefined, { mergeable: false }) } })), null);
  assert.match(await judge(1, api({ open, pulls: { 3: pr(3, undefined, { mergeable: null }) } })), /3 reviewed PRs/);
});

const group = (body = 'Group members: #1, #2, #3') => pr(9, body);
const withGroup = (opts = {}) => api({ ...opts, pulls: { 9: group(), ...opts.pulls } });

test('group passes when every member head is contained and PR Gate passed', async () => {
  assert.equal(await judge(9, withGroup()), null);
  assert.equal(await judge(9, withGroup({ status: 'identical' })), null);
});

test('group fails when a member head is not contained', async () => {
  for (const bad of ['diverged', 'behind']) {
    const msg = await judge(9, withGroup({ status: (base) => (base === sha(2) ? bad : 'ahead') }));
    assert.match(msg, /member #2 is not in this group/);
  }
});

test('group size, itself and closed members are refused', async () => {
  assert.match(await judge(9, api({ pulls: { 9: group('Group members: #1, #2') } })), /names 2 PRs/);
  assert.match(await judge(9, api({ pulls: { 9: group('Group members: #1,#2,#3,#4,#5,#6,#7') } })), /names 7 PRs/);
  assert.match(await judge(9, api({ pulls: { 9: group('Group members: none') } })), /names 0 PRs/);
  assert.match(await judge(9, api({ pulls: { 9: group('Group members: #1, #2, #9') } })), /lists itself/);
  assert.match(await judge(9, withGroup({ pulls: { 2: pr(2, '', { state: 'closed' }) } })), /#2 is not open/);
  assert.deepEqual(groupMembers('Group members: #1, #1, #2'), [1, 2]);
});

test('a skipped, missing or unfinished test never counts as passed for a group', async () => {
  for (const conclusion of ['skipped', 'neutral', 'failure', null]) {
    assert.match(await judge(9, withGroup({ jobs: [{ name: 'unit', conclusion }] })), /have not all passed.*unit/);
  }
  assert.match(await judge(9, withGroup({ runs: [] })), /no finished run/);
  assert.match(await judge(9, withGroup({ jobs: [] })), /no finished run/);
  assert.match(await judge(9, withGroup({ runs: [{ ...gateRun, status: 'in_progress', conclusion: null }] })), /no finished run/);
  assert.match(await judge(9, withGroup({ runs: [{ ...gateRun, conclusion: 'cancelled' }] })), /no finished run/);
});

test('a docs-only group needs no PR Gate run', async () => {
  assert.equal(await judge(9, withGroup({ runs: [], files: ['docs/a.json', 'README.md'] })), null);
});

test('a PR into another branch is not judged; an unreadable body fails', async () => {
  assert.equal(await judge(1, api({ pulls: { 1: pr(1, '', { base: { ref: 'release/prod-x' } }) } })), null);
  assert.match(await judge(1, api({ pulls: { 1: pr(1, '<!-- open') } })), /unclosed/);
});

test('unreadable GitHub fails closed', async () => {
  const down = { ...api(), openPrs: async () => { throw new Error('HTTP 502'); } };
  await assert.rejects(judge(1, down), /502/);
  const script = fileURLToPath(new URL('../check-group-merge.mjs', import.meta.url));
  assert.throws(() => execFileSync(process.execPath, [script], { env: { PATH: '', REPO: 'o/r', PR_NUMBER: '1' }, stdio: 'pipe' }), (e) => {
    assert.equal(e.status, 1);
    assert.match(e.stdout.toString(), /group merge rule cannot be checked/);
    return true;
  });
});

test('wiring: review-gate.yml runs the check after the other checks', () => {
  const yml = readFileSync(new URL('../../../.github/workflows/review-gate.yml', import.meta.url), 'utf8');
  assert.ok(yml.indexOf('node scripts/ci/check-group-merge.mjs') > yml.indexOf('node scripts/ci/wait-for-pr-checks.mjs'));
});

test('a reviewed PR untouched for 1 hour may merge alone; under 1 hour the group rule stays', async () => {
  const now = ALONE_FROM + 6 * 3600e3;
  const ago = (min) => new Date(now - min * 60e3).toISOString();
  const run = (extra, body) => {
    const mine = pr(1, body, extra);
    return judge(1, api({ open: [mine, pr(2), pr(3), pr(4)], pulls: { 1: mine } }), now);
  };
  assert.equal(await run({ updated_at: ago(61) }), null);
  assert.match(await run({ updated_at: ago(59) }), /reviewed PRs are waiting.*re-run this job after .* IST/);
  assert.match(await run({ updated_at: ago(600), draft: true }), /reviewed PRs are waiting/);
  assert.match(await run({ updated_at: ago(600) }, 'no review'), /reviewed PRs are waiting/);
  assert.match(await run({}), /reviewed PRs are waiting/);
});

test('before the start time the hour releases nothing', async () => {
  const mine = pr(1, undefined, { updated_at: '2026-12-26T00:00:00Z' });
  const msg = await judge(1, api({ open: [mine, pr(2), pr(3)], pulls: { 1: mine } }), ALONE_FROM - 1000);
  assert.match(msg, /reviewed PRs are waiting/);
});

test('a held PR never merges, alone or in a group', async () => {
  const held = pr(1, `Hold: after 27 December\nReview: PASS @ ${sha(1).slice(0, 12)}\nSingle merge: x, approved by coordinator`, { updated_at: '2026-12-26T00:00:00Z' });
  assert.match(await judge(1, api({ pulls: { 1: held } }), ALONE_FROM + 9e7), /is held/);
  assert.match(await judge(9, withGroup({ pulls: { 1: held } })), /#1 is held/);
  assert.deepEqual(waitingPrs([held, pr(2)]), [2]);
  assert.equal(holdReason('<!-- Hold: x -->'), null);
});

test('a hold written as bold, list item, quote, heading or with no reason still holds', () => {
  for (const line of ['**Hold:** x', '**Hold**: x', '- Hold: x', '> Hold: x', '## Hold: x', 'Hold:', 'hold : x']) {
    assert.notEqual(holdReason(`text\n${line}\nmore`), null, line);
  }
  for (const line of ['Holding table: fixed', 'This PR does not hold: it merges', 'Hold lines are new']) assert.equal(holdReason(line), null, line);
});
