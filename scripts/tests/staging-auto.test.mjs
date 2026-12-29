import test from 'node:test';
import assert from 'node:assert/strict';
import { behindSince, holdEnded, plan, settle, ALERT_AFTER_MS, RETRY_FOR_MS } from '../deploy/staging-auto.mjs';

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

const auto = (number, sha) => ({ number, body: `until: x\nauto-sha: ${sha}`, created_at: ago(30) });
const byHand = { number: 7, body: 'until: x', created_at: ago(30) };
const CAND = 'c'.repeat(40);
const holds = [auto(1, CAND), byHand];
const inProd = (sha) => sha === CAND;

test('a candidate deploy opens a hold, once', () => {
  assert.equal(settle({ phase: 'before', slot: 'staging', sha: CAND, isMain: false, holds: [byHand] }).open, true);
  assert.equal(settle({ phase: 'before', slot: 'staging', sha: CAND, isMain: false, holds }).open, false);
});

test('a deploy of the head of main opens no hold and, once done, ends the automatic ones only', () => {
  assert.equal(settle({ phase: 'before', slot: 'staging', sha: HEAD, isMain: true, holds }).open, false);
  assert.deepEqual(settle({ phase: 'after', ok: true, slot: 'staging', sha: HEAD, isMain: true, holds }).close, [1]);
});

test('a new candidate ends the older automatic hold', () => {
  const two = [auto(1, CAND), auto(2, 'd'.repeat(40)), byHand];
  assert.deepEqual(settle({ phase: 'after', ok: true, slot: 'staging', sha: CAND, isMain: false, holds: two }).close, [2]);
});

test('a failed test-site deploy ends the hold it opened', () => {
  assert.deepEqual(settle({ phase: 'after', ok: false, slot: 'staging', sha: CAND, isMain: false, holds }).close, [1]);
});

test('going live ends the hold of what went live; a failed live deploy ends nothing', () => {
  const two = [auto(1, CAND), auto(2, 'd'.repeat(40)), byHand];
  assert.deepEqual(settle({ phase: 'after', ok: true, slot: 'prod', sha: HEAD, holds: two, contained: inProd }).close, [1]);
  assert.deepEqual(settle({ phase: 'after', ok: false, slot: 'prod', sha: HEAD, holds: two, contained: inProd }).close, []);
});

test("a release branch cut at main's head is still a candidate and keeps its hold", () => {
  assert.equal(settle({ phase: 'before', slot: 'staging', sha: HEAD, isMain: false, holds: [] }).open, true);
  assert.deepEqual(settle({ phase: 'after', ok: true, slot: 'staging', sha: HEAD, isMain: false, holds: [auto(3, HEAD)] }).close, []);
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
