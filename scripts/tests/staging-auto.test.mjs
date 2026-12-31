import test from 'node:test';
import assert from 'node:assert/strict';
import { behindSince, holdEnded, opening, over, plan, ALERT_AFTER_MS, RETRY_FOR_MS } from '../deploy/staging-auto.mjs';

const NOW = Date.parse('2026-12-29T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const HEAD = 'a'.repeat(40);
const SERVED = 'b'.repeat(40);
const BASE = {
  head: HEAD, headAt: ago(12), since: NOW - 12 * 60_000, served: SERVED, builtAt: ago(600), offMain: false, onProd: null,
  changed: ['scraper/src/index.ts'], deployRuns: [], queueRuns: [], proofRuns: [], holds: [], liveRun: false, load: 0.4, cpuCount: 2, now: NOW,
};
const run = (over) => plan({ ...BASE, ...over });
const hold = { number: 9, body: `until: ${ago(-60)}`, created_at: ago(30) };

test('quiet for 10 minutes: dispatch and look again', () => {
  const got = run({});
  assert.equal(got.state, 'dispatch', got.why);
  assert.equal(got.again, true);
});

test('main moved 3 minutes ago: wait, no alert', () => {
  const got = run({ headAt: ago(3), since: NOW - 3 * 60_000 });
  assert.equal(got.state, 'wait');
  assert.equal(got.alert, false);
});

test('steady merging cannot delay: an unserved merge older than 15 minutes skips the quiet rule', () => {
  assert.equal(run({ headAt: ago(1), since: NOW - 16 * 60_000 }).state, 'dispatch');
});

test('a queued run of the staging deploy queue is never pushed out by a dispatch', () => {
  const got = run({ queueRuns: [{ status: 'pending', head_sha: HEAD }] });
  assert.equal(got.state, 'wait');
  assert.match(got.why, /queued or running/);
});

test('hold on: nothing is dispatched and nothing is alerted, however old the merge', () => {
  const got = run({ holds: [hold], since: NOW - 300 * 60_000 });
  assert.equal(got.state, 'held');
  assert.equal(got.alert, false);
  assert.equal(got.again, false);
});

test('a missed update alerts after 30 minutes', () => {
  const over = { liveRun: true, headAt: ago(31), since: NOW - ALERT_AFTER_MS - 60_000 };
  assert.equal(run(over).alert, true);
  assert.equal(run({ ...over, since: NOW - 20 * 60_000 }).alert, false);
});

test('an unreadable test site is a missed update, not a hold', () => {
  const got = run({ served: null, offMain: null, changed: null, since: NOW - 40 * 60_000 });
  assert.equal(got.state, 'wait');
  assert.equal(got.alert, true);
});

test('retries end after their limit', () => {
  assert.equal(run({ liveRun: true, since: NOW - RETRY_FOR_MS - 1 }).again, false);
});

test('current or documents-only: done', () => {
  for (const over of [{ served: HEAD }, { changed: ['docs/x.md', 'README.md'] }]) {
    const got = run(over);
    assert.equal(got.state, 'current');
    assert.equal(got.again, false);
    assert.equal(got.alert, false);
  }
});

test('behindSince is the oldest merge on main the site lacks, not the branch commits inside it', () => {
  const c = (sha, parents, min) => ({ sha, parents: parents.map((p) => ({ sha: p })), commit: { committer: { date: ago(min) } } });
  const commits = [c('old-branch', [SERVED], 900), c('m1', [SERVED, 'old-branch'], 40), c(HEAD, ['m1'], 5)];
  assert.equal(behindSince(commits, HEAD), NOW - 40 * 60_000);
  assert.equal(behindSince([], HEAD), null);
});

const auto = (number, sha, openedMinAgo = 30) => ({ number, body: `until: ${ago(openedMinAgo - 24 * 60)}\nauto-sha: ${sha}`, created_at: ago(openedMinAgo) });
const byHand = { number: 7, body: 'until: x', created_at: ago(30) };
const CAND = 'c'.repeat(40);
const notLive = () => false;
const ends = (over_) => over({ holds: [auto(1, CAND), byHand], now: NOW, inProd: notLive, ...over_ }).map((h) => h.number);

test('a candidate deploy opens a hold; main with no ref does not; a release branch at main head does', () => {
  assert.equal(opening({ slot: 'staging', sha: CAND, isMain: false, holds: [byHand] }).open, true);
  assert.equal(opening({ slot: 'staging', sha: HEAD, isMain: true, holds: [] }).open, false);
  assert.equal(opening({ slot: 'staging', sha: HEAD, isMain: false, holds: [] }).open, true);
  assert.equal(opening({ slot: 'prod', sha: CAND, isMain: false, holds: [] }).open, false);
});

test('a redeploy of the same candidate restarts its hold, even over an expired open one', () => {
  for (const age of [30, 25 * 60]) {
    const got = opening({ slot: 'staging', sha: CAND, isMain: false, holds: [auto(1, CAND, age), byHand] });
    assert.deepEqual([got.open, got.close], [true, [1]]);
  }
});

test('way back running: the release hold stays, whatever the site serves', () => {
  assert.deepEqual(ends({}), []);
  assert.deepEqual(opening({ slot: 'staging', sha: SERVED, isMain: false, live: true, holds: [auto(1, CAND)] }), { open: false, close: [] });
  assert.equal(run({ offMain: false, holds: [auto(1, CAND)] }).state, 'held', 'main merged during the way back');
});

test('a newer release version replaces the older hold; main deployed by hand gives the release up', () => {
  assert.deepEqual(opening({ slot: 'staging', sha: HEAD, isMain: false, holds: [auto(1, CAND), byHand] }), { open: true, close: [1] });
  assert.deepEqual(opening({ slot: 'staging', sha: HEAD, isMain: true, holds: [auto(1, CAND), byHand] }), { open: false, close: [1] });
});

test('a hold is over once live or after 24 h; hand holds stay', () => {
  assert.deepEqual(ends({ inProd: (s) => s === CAND }), [1]);
  const late = over({ holds: [auto(1, CAND, 25 * 60)], now: NOW, inProd: notLive });
  assert.equal(late[0].alert, true, 'a hold that runs out before the release is live is told');
});

test('a running release check is looked at again', () => {
  const got = run({ proofRuns: [{ status: 'in_progress', name: 'audit' }] });
  assert.equal(got.state, 'held');
  assert.equal(got.again, true);
});

test('after a long hold the limits start when it ended, not at the merge', () => {
  const got = run({ since: NOW - 300 * 60_000, freedAt: NOW - 5 * 60_000, liveRun: true });
  assert.equal(got.alert, false);
  assert.equal(got.again, true);
});

test('holdEnded: the last closed or timed-out hold, never one still on', () => {
  const closed = { closed_at: ago(20), created_at: ago(100), body: '' };
  const expired = { created_at: ago(100), body: `until: ${ago(10)}` };
  assert.equal(holdEnded([closed, expired, hold], NOW), NOW - 10 * 60_000);
  assert.equal(holdEnded([hold], NOW), 0);
});
