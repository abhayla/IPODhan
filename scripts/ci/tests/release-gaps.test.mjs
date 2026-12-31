// The four gaps the release brief's shadow run on C39 showed against the hand review (27 Dec 2026).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { check, judgeReleaseSize, reviewGaps, sizeOfRelease, verdict } from '../release-brief.mjs';
import { judgeSecretScan } from '../release-d178.mjs';
import { handEditedFrom, handEditedSince, inRereadScope, judgeReread, judgeReleaseGo, parseReadings, versionSteps } from '../release-gaps.mjs';

const C39 = '1bc0fb36598bcabb1b686fb2f0565932468e3fb9';
const rel = (over = {}) => ({
  id: '20261227-REL-C39-1', stage: 'REL', sha: C39.slice(0, 12), verdict: 'GO', blockers: 'none',
  proof_done: '2026-12-27T01:00:00+05:30', audit_done: '2026-12-27T01:10:00+05:30', go_at: '2026-12-27T01:12:00+05:30', ...over,
});
const judge = (...records) => judgeReleaseGo({ records, candidate: C39 });

test('D260: a GO after the proofs and audits passes at once, whenever the branch was cut', () => {
  assert.equal(judge(rel()).ok, true, judge(rel()).why);
});

test('no release review of this sha is never a pass', () => {
  assert.equal(judge().ok, false);
  assert.equal(judge(rel({ sha: 'a'.repeat(40) })).ok, false);
});

test('a GO record without the proof, audit or blocker fields is never a pass', () => {
  for (const key of ['go_at', 'proof_done', 'audit_done', 'blockers']) assert.equal(judge(rel({ [key]: undefined })).ok, false, key);
});

test('the newest release review decides: a later NO-GO or a GO with items removed refuses', () => {
  const later = (verdict) => rel({ id: '20261227-REL-C39-2', verdict });
  assert.match(judge(rel(), later('NO-GO')).why, /says NO-GO/);
  assert.equal(judge(rel(), later('GO WITH ITEMS REMOVED')).ok, false);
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
    mkdirSync(dirname(join(dir, file)), { recursive: true });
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

test('a PR with no CI scan passes only when its own added lines scan clean', () => {
  const stacked = { number: 2330, head: { sha: sha('a') }, runs: [] };
  const carrier = { number: 2334, head: { sha: sha('b') }, runs: [{ conclusion: 'success' }] };
  const clean = () => {};
  const found = () => { throw new Error('credential'); };
  assert.equal(judgeSecretScan([stacked, carrier], clean).ok, true);
  assert.equal(judgeSecretScan([stacked, carrier], found).ok, false);
  assert.equal(judgeSecretScan([stacked, carrier]).ok, false);
  assert.equal(judgeSecretScan([{ ...stacked, runs: [{ conclusion: 'failure' }] }, carrier], clean).ok, false);
});

test("another PR's PASS never covers a hand-made commit", () => {
  const { dir, run, commit } = repo();
  const trunk = run('rev-parse', 'HEAD');
  run('checkout', '-qb', 'pr');
  const reviewed = commit('b', '1\n');
  const extra = commit('b', '2\n');
  run('checkout', '-qb', 'later');
  const later = commit('d', '1\n');
  const pulls = [pull(2270, extra), pull(2400, later)];
  const records = [rec('20261226-R-PR2270-1', 2270, reviewed), rec('20261226-R-PR2400-1', 2400, later)];
  const handEdited = handEditedFrom({ before: () => trunk, fetched: (p) => p.head.sha, present: () => true, cwd: dir });
  const gaps = reviewGaps(pulls, records, new Map(), no, pulls, handEdited);
  assert.equal(gaps.length, 1);
  assert.match(gaps[0], /^#2270/);
});

test('a BLOCK on the exact head is final, with or without a PR number on it', () => {
  const pulls = [pull(2400, sha('h'))];
  const records = [rec('20261226-R-PR2400-1', 2400, sha('a')), rec('20261226-R-row-1', null, sha('h'), 'BLOCK')];
  assert.equal(reviewGaps(pulls, records, new Map(), no, pulls, () => []).length, 1);
});

test('a document that is not COMPLETED is not read; an IPO without documents is named', () => {
  const required = { RHP: 'extract_filing.py@2026-12-26' };
  const doc = { type: 'RHP', is_active: true, version: 'extract_filing.py@2026-12-26', extraction_status: 'FAILED' };
  assert.equal(judgeReread({ required, scope: ['x'], readings: new Map([['x', [doc]]]) }).status, 'FAIL');
  const bare = judgeReread({ required, scope: ['y'], readings: new Map([['y', []]]) });
  assert.equal(bare.ok, true);
  assert.match(bare.lines.join(' '), /y: has no document/);
});

// D180 (owner, 27 Dec 2026): at most 10 fixes per release, and document reader changes ship in their own release.
const pr = (number, body = '') => ({ number, body });
const part = (number, ...files) => ({ pr: number, files, sha: `sha${number}` });
const size = (parts, pulls = parts.map((p) => pr(p.pr)), changed = parts.flatMap((p) => p.files)) => judgeReleaseSize({ pulls, parts, changed });
const fixes = (n, from = 1) => Array.from({ length: n }, (_, i) => part(from + i, `web/app/p${from + i}.tsx`));
const READER = 'scraper/scripts/extract_filing.py';

test('D180: ten fixes pass and the eleventh makes the release NOT READY', () => {
  assert.equal(size(fixes(10)).ok, true);
  const got = size(fixes(11));
  assert.equal(got.ok, false);
  assert.match(got.lines.join('\n'), /11 fixes, at most 10/);
  assert.equal(verdict([check('size', got.ok ? 'PASS' : 'FAIL', got.lines)]).ready, false);
});

test('D180: a document reader change beside any other fix is NOT READY, alone it passes', () => {
  for (const reader of [READER, 'scraper/scripts/anchor_grid.py', 'scraper/scripts/requirements.txt', 'scraper/src/services/extractor-version-floors.ts']) {
    const got = size([part(1, reader, 'scraper/src/services/filing-persister.ts'), part(2, 'web/app/page.tsx')]);
    assert.equal(got.ok, false, reader);
    assert.match(got.lines.join('\n'), /reader changes #1 ship with other fixes #2/);
  }
  assert.equal(size([part(1, READER), part(2, 'scraper/scripts/kpi_table.py')]).ok, true);
  assert.equal(size([part(1, 'scraper/scripts/test_ratio_layouts.py'), part(2, 'web/app/page.tsx')]).ok, true);
});

test('D180: documents, tests and CI files are not fixes; a group PR counts its members, never itself', () => {
  const quiet = [part(20, 'docs/a.md'), part(21, 'web/tests/unit/x.test.ts'), part(22, '.github/workflows/pr-gate.yml', 'scripts/ci/release-brief.mjs'), part(23, '.claude/rules/a.md')];
  const group = part(30, 'web/app/p101.tsx');
  const pulls = [...fixes(10, 101), ...quiet].map((p) => pr(p.pr)).concat(pr(30, 'Group members: #101, #102'));
  assert.equal(size([...fixes(10, 101), ...quiet, group], pulls).ok, true);
  // a member the release list does not hold is still a fix
  assert.equal(size([...fixes(10, 101), group], [...fixes(10, 101).map((p) => pr(p.pr)), pr(30, 'Group members: #101, #999')]).ok, false);
});

test('D180: the two Lighthouse settings files are not a fix beside a reader change; any other web/ file is', () => {
  const speed = part(2571, '.github/workflows/ci.yml', 'web/lighthouserc.js', 'web/lighthouserc.json');
  assert.equal(size([part(2578, READER), speed]).ok, true);
  for (const other of ['web/app/page.tsx', 'web/lighthouserc.cjs', 'web/next.config.js', 'web/lighthouserc.js.bak', 'web/app/lighthouserc.js']) {
    const got = size([part(2578, READER), part(2, 'web/lighthouserc.js', other)]);
    assert.equal(got.ok, false, other);
    assert.match(got.lines.join('\n'), /reader changes #2578 ship with other fixes #2/);
  }
});

test('D180: what cannot be read is counted, and a change that is no longer in the release is not', () => {
  assert.equal(size(fixes(10), [...fixes(11).map((p) => pr(p.pr))]).ok, false);
  assert.equal(size([...fixes(10), { pr: null, files: ['web/app/direct.tsx'], sha: 'c'.repeat(40), commits: ['c'.repeat(40)] }], fixes(10).map((p) => pr(p.pr))).ok, false);
  // #1 and its revert leave no difference from production
  const undone = [part(1, READER), part(2, READER), part(3, 'web/app/page.tsx')];
  assert.equal(size(undone, [pr(2), pr(3)], ['web/app/page.tsx']).ok, true);
});

// Through git, as the brief reads it: R-2381-1 found commits without a PR number were dropped before the count.
test('D180: commits without a PR number count and are read for reader files', () => {
  const { dir, run, commit } = repo();
  const prodSha = run('rev-parse', 'HEAD');
  for (let i = 0; i < 11; i += 1) commit(`web/app/p${i}.tsx`, `${i}\n`);
  commit(READER, 'x\n');
  const got = sizeOfRelease({ prodSha, candidate: run('rev-parse', 'HEAD'), pulls: [], cwd: dir });
  assert.equal(got.ok, false);
  assert.match(got.lines.join('\n'), /12 fixes/);
  assert.match(got.lines.join('\n'), /reader changes commit [0-9a-f]{12} ship with other fixes/);
});

test('D180: a release-branch merge without a PR number counts its member once, and its conflict fix not at all', () => {
  const { dir, run, commit } = repo();
  const prodSha = run('rev-parse', 'HEAD');
  run('checkout', '-qb', 'fix');
  const head = commit('web/app/p.tsx', 'fix\n');
  run('checkout', '-q', 'main');
  commit('web/app/p.tsx', 'other\n');
  assert.throws(() => run('merge', '-q', '--no-ff', 'fix'));
  writeFileSync(join(dir, 'web/app/p.tsx'), 'both\n');
  run('commit', '-qam', 'Merge PR 501 into group 1');
  const got = sizeOfRelease({ prodSha, candidate: run('rev-parse', 'HEAD'), pulls: [{ number: 501, body: '', head: { sha: head } }], cwd: dir });
  // the member, and the commit made directly on the line
  assert.match(got.lines.join('\n'), /^2 fixes/);
});

test('D180: a group member that was reverted out of the release is not counted', () => {
  const parts = fixes(10, 101);
  const pulls = [...parts.map((p) => pr(p.pr)), pr(300, 'Group members: #101, #999')];
  assert.equal(judgeReleaseSize({ pulls, parts, changed: parts.flatMap((p) => p.files), gone: new Set([999]) }).ok, true);
});
