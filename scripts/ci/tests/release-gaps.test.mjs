// The four gaps the release brief's shadow run on C39 showed against the hand review (27 Dec 2026).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { reviewGaps } from '../release-brief.mjs';
import { judgeSecretScan } from '../release-d178.mjs';
import { handEditedSince, inRereadScope, judgeReread, judgeReviewTiming, parseReadings, versionSteps } from '../release-gaps.mjs';

const C39 = '1bc0fb36598bcabb1b686fb2f0565932468e3fb9';
const rel = (started, sha = C39) => ({ id: '20261227-REL-C39-1', stage: 'REL', sha, started });

test('C39 F1: a review that started 00:15 on a branch cut at 00:14 is not 2 h before the cut', () => {
  const got = judgeReviewTiming({ records: [rel('2026-12-27T00:15:35+05:30')], candidate: C39, branchCreated: '2026-12-26T18:44:46Z', plannedCut: undefined });
  assert.equal(got.ok, false);
  assert.match(got.why, /need 120/);
});

test('C39: the same review passes on the branch cut again at 02:16', () => {
  const got = judgeReviewTiming({ records: [rel('2026-12-27T00:15:35+05:30')], candidate: C39, branchCreated: '2026-12-26T20:46:00Z' });
  assert.equal(got.ok, true);
});

test('no release review of this sha, or no cut time, is never a pass', () => {
  assert.equal(judgeReviewTiming({ records: [rel('2026-12-26T12:00:00+05:30', 'a'.repeat(40))], candidate: C39, branchCreated: '2026-12-26T20:46:00Z' }).ok, false);
  assert.equal(judgeReviewTiming({ records: [rel('2026-12-27T00:15:35+05:30')], candidate: C39 }).ok, false);
});

const floors = (entries) => entries.map(([v, types]) => `  '${v}': [${types.map((t) => `'${t}'`).join(', ')}],`).join('\n');
const PROD_FLOORS = floors([['extract_filing.py@2026-12-26a', ['RHP', 'PROSPECTUS']]]);
const CAND_FLOORS = floors([['extract_filing.py@2026-12-26a', ['RHP', 'PROSPECTUS']], ['extract_filing.py@2026-12-27a', ['RHP', 'PROSPECTUS']]]);

test('a version step is what the candidate adds to the floors production has', () => {
  assert.deepEqual(versionSteps(PROD_FLOORS, CAND_FLOORS), { RHP: 'extract_filing.py@2026-12-27a', PROSPECTUS: 'extract_filing.py@2026-12-27a' });
  assert.deepEqual(versionSteps(CAND_FLOORS, CAND_FLOORS), {});
});

test('D177: only open, upcoming and closed in the last 7 days', () => {
  const now = Date.parse('2026-12-27T01:00:00+05:30');
  const ipo = (status, closeDate, offeringType = 'IPO') => ({ slug: 'x', status, closeDate, offeringType });
  assert.equal(inRereadScope(ipo('UPCOMING', null), now), true);
  assert.equal(inRereadScope(ipo('OPEN', '2026-12-29'), now), true);
  assert.equal(inRereadScope(ipo('LISTED', '2026-12-21'), now), true);
  assert.equal(inRereadScope(ipo('CLOSED', '2026-12-19'), now), false);
  assert.equal(inRereadScope(ipo('OPEN', '2026-12-29', 'RIGHTS'), now), false);
});

const log = (slug, version) => [
  `2026-12-27T00:47:00.0Z ===== ${slug} =====`,
  `2026-12-27T00:47:00.1Z   document {"id":"1","type":"RHP","is_active":true,"extraction_status":"COMPLETED","version":${JSON.stringify(version)}}`,
  '2026-12-27T00:47:00.2Z   document {"id":"2","type":"RHP","is_active":false,"extraction_status":"COMPLETED","version":null}',
  '2026-12-27T00:47:00.3Z   document {"id":"3","type":"DRHP","is_active":true,"extraction_status":"COMPLETED","version":null}',
].join('\n');

test('C39 F4: a document of a stepped type read before the step, or never read for, is unfinished', () => {
  const required = { RHP: 'extract_filing.py@2026-12-27a' };
  const scope = ['harit-industries', 'anjali', 'neptune'];
  const readings = parseReadings([log('harit-industries', 'extract_filing.py@2026-12-26a'), log('anjali', 'extract_filing.py@2026-12-27a')]);
  const got = judgeReread({ required, scope, readings });
  assert.equal(got.ok, false);
  assert.equal(got.status, 'FAIL');
  assert.ok(got.lines.some((l) => l.startsWith('harit-industries: RHP read by extract_filing.py@2026-12-26a')));
  assert.ok(got.lines.some((l) => l.startsWith('neptune: not in any reading')));
  assert.ok(!got.lines.some((l) => l.startsWith('anjali')));
  assert.equal(judgeReread({ required, scope: ['anjali'], readings }).ok, true);
});

test('a reading without the version column, or an unread scope, is NOT RUN, never a pass', () => {
  const old = '===== anjali =====\n  document {"id":"1","type":"RHP","is_active":true,"extraction_status":"COMPLETED"}';
  const required = { RHP: 'extract_filing.py@2026-12-27a' };
  assert.equal(judgeReread({ required, scope: ['anjali'], readings: parseReadings([old]) }).status, 'NOT RUN');
  assert.equal(judgeReread({ required, scope: [], readings: new Map() }).status, 'NOT RUN');
  assert.equal(judgeReread({ required: {}, scope: [], readings: new Map() }).ok, true);
});

// A real repository: what "the merge added no change of its own" means.
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'gaps-'));
  const run = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
  const commit = (file, text) => {
    writeFileSync(join(dir, file), text);
    run('add', file);
    run('commit', '-qm', `${file} ${text}`);
    return run('rev-parse', 'HEAD');
  };
  run('init', '-q', '-b', 'main');
  commit('a', '1\n');
  return { dir, run, commit };
}

test('a clean merge of main adds nothing; a new commit or a hand-resolved conflict does', () => {
  const { dir, run, commit } = repo();
  run('checkout', '-qb', 'pr');
  const reviewed = commit('b', '1\n');
  run('checkout', '-q', 'main');
  const trunk = commit('c', '1\n');
  run('checkout', '-q', 'pr');
  run('merge', '-q', '--no-edit', 'main');
  assert.deepEqual(handEditedSince(run('rev-parse', 'HEAD'), [reviewed], trunk, dir), []);
  const extra = commit('b', '2\n');
  assert.deepEqual(handEditedSince(extra, [reviewed], trunk, dir), [extra]);

  run('checkout', '-q', 'main');
  const theirs = commit('a', 'main\n');
  run('checkout', '-qb', 'pr2', reviewed);
  const mine = commit('a', 'mine\n');
  assert.throws(() => run('merge', '-q', '--no-edit', 'main'));
  writeFileSync(join(dir, 'a'), 'resolved by hand\n');
  run('commit', '-qam', 'merge main');
  const resolved = run('rev-parse', 'HEAD');
  assert.deepEqual(handEditedSince(resolved, [mine], theirs, dir), [resolved]);
});

const rec = (id, pr, sha, verdict = 'PASS') => ({ id, pr, sha, verdict, stage: 'R', updatedAt: '2026-12-26T08:00:00Z' });
const sha = (c) => c.repeat(40);
const pull = (number, head, body = 'Review tier: 1') => ({ number, head: { sha: head }, body });
const no = () => false;

test('a group head counts only when every member passed and the merge added nothing', () => {
  const pulls = [pull(2299, sha('g'), 'Group members: #2289, #2277'), pull(2289, sha('a')), pull(2277, sha('b'))];
  const records = [rec('20261226-R-PR2289-1', 2289, sha('a')), rec('20261226-R-PR2277-1', 2277, sha('b'))];
  const clean = () => [];
  assert.deepEqual(reviewGaps(pulls, records, new Map(), no, pulls, clean), []);
  assert.equal(reviewGaps(pulls, records, new Map(), no, pulls, () => ['f'.repeat(40)]).length, 1);
  assert.equal(reviewGaps(pulls, records.slice(0, 1), new Map(), no, pulls, clean).length, 2);
});

test('a merge-only head counts as its reviewed sha; a later BLOCK or no PASS at all does not', () => {
  const pulls = [pull(2274, sha('h'))];
  const passed = [rec('20261225-R-PR2274-1', 2274, sha('a'))];
  assert.deepEqual(reviewGaps(pulls, passed, new Map(), no, pulls, () => []), []);
  assert.equal(reviewGaps(pulls, passed, new Map(), no, pulls, () => ['f'.repeat(40)]).length, 1);
  assert.equal(reviewGaps(pulls, [...passed, rec('20261225-R-PR2274-2', 2274, sha('c'), 'BLOCK')], new Map(), no, pulls, () => []).length, 1);
  assert.equal(reviewGaps(pulls, [], new Map(), no, pulls, () => []).length, 1);
});

test('a stacked PR with no scan is covered only by a passed scan of a main-based PR that holds its head', () => {
  const stacked = { number: 2330, head: { sha: sha('a') }, base: { ref: 'claude/c39-g5' }, runs: [] };
  const carrier = { number: 2334, head: { sha: sha('b') }, base: { ref: 'main' }, runs: [{ conclusion: 'success' }] };
  const holds = (h, s) => h === sha('a') && s === sha('b');
  assert.equal(judgeSecretScan([stacked, carrier], holds).ok, true);
  assert.equal(judgeSecretScan([stacked, carrier], no).ok, false);
  assert.equal(judgeSecretScan([stacked, { ...carrier, base: { ref: 'claude/x' } }], holds).ok, false);
  assert.equal(judgeSecretScan([{ ...stacked, runs: [{ conclusion: 'failure' }] }, carrier], holds).ok, false);
});
