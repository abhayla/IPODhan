import test from 'node:test';
import assert from 'node:assert/strict';
import { activeHold, guard, stagingDue, PROOF_WORKFLOWS } from '../deploy/staging-due.mjs';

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

test('two merges within 20 minutes give one update, 20 minutes after the second', () => {
  const first = NOW - 30 * 60_000;
  const second = first + 15 * 60_000;
  const at = (now, headAt) => due({ now, headAt: new Date(headAt).toISOString() }).due;
  assert.equal(at(second - 60_000, first), false, '14 min after the first merge');
  assert.equal(at(first + 25 * 60_000, second), false, '25 min after the first, 10 after the second');
  assert.equal(at(second + 20 * 60_000, second), true);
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
    [{ headAt: ago(19) }, /20 quiet minutes/],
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

test('a head that already ran a deploy waits an hour, and two runs stop the retries, whatever they concluded', () => {
  const ran = (min, conclusion = 'failure') => ({ head_sha: HEAD, head_branch: 'main', status: 'completed', conclusion, updated_at: ago(min) });
  for (const c of ['failure', 'timed_out', 'cancelled', 'success']) {
    assert.equal(due({ deployRuns: [ran(30, c)] }).due, false, c);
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
