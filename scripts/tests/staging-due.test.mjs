import test from 'node:test';
import assert from 'node:assert/strict';
import { activeHold, stagingDue, PROOF_WORKFLOWS } from '../deploy/staging-due.mjs';

const NOW = Date.parse('2026-12-27T12:00:00Z');
const HEAD = 'a'.repeat(40);
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const BASE = {
  head: HEAD, headAt: ago(21), served: 'b'.repeat(40), changed: ['scraper/src/index.ts'],
  deployRuns: [], proofRuns: [], holds: [], liveRun: false, load: 0.4, cpuCount: 2, now: NOW,
};
const due = (over) => stagingDue({ ...BASE, ...over });

test('due when main is quiet, staging is behind and nothing is in the way', () => {
  assert.equal(due({}).due, true, due({}).why);
});

test('an unreadable staging sha still deploys once main is quiet', () => {
  assert.equal(due({ served: null, changed: null }).due, true);
});

test('each reason holds the deploy and names itself', () => {
  const cases = [
    [{ served: HEAD.slice(0, 12) }, /already serves/],
    [{ changed: ['docs/a.md', 'README.md'] }, /only documents/],
    [{ headAt: ago(19) }, /20 quiet minutes/],
    [{ headAt: 'not a time' }, /quiet minutes/],
    [{ proofRuns: [{ status: 'in_progress', name: 'Release brief' }] }, /release check running/],
    [{ liveRun: true }, /data run is live/],
    [{ liveRun: null }, /cannot tell/],
    [{ deployRuns: [{ status: 'queued' }] }, /queued or running/],
    [{ load: 2 }, /box load/],
    [{ holds: [{ number: 3, body: `until: ${ago(-30)}` }] }, /#3 holds/],
  ];
  for (const [over, why] of cases) {
    const got = due(over);
    assert.equal(got.due, false, JSON.stringify(over));
    assert.match(got.why, why);
  }
});

test('a failed deploy of the same head waits an hour, and two failures stop the retries', () => {
  const failed = (min) => ({ head_sha: HEAD, status: 'completed', conclusion: 'failure', updated_at: ago(min) });
  assert.equal(due({ deployRuns: [failed(30)] }).due, false);
  assert.equal(due({ deployRuns: [failed(90)] }).due, true);
  assert.match(due({ deployRuns: [failed(90), failed(200)] }).why, /2 deploys/);
  assert.equal(due({ deployRuns: [{ ...failed(5), head_sha: 'c'.repeat(40) }] }).due, true);
});

test('a hold expires, and a hold with no readable until time stays held', () => {
  assert.equal(activeHold([{ number: 1, body: `proof\nuntil: ${ago(1)}` }], NOW), null);
  assert.match(activeHold([{ number: 2, body: 'until: 17:00 IST' }], NOW), /no readable/);
  assert.match(activeHold([{ number: 3, body: '' }], NOW), /no readable/);
  assert.match(activeHold([{ number: 4, body: 'until: 2026-12-27 23:00+05:30' }], NOW), /holds staging/);
});

test('every workflow a release proof runs is on the watch list', () => {
  for (const w of ['release-brief.yml', 'reference-diff-guard.yml', 'audit-readings.yml', 'scraper-run-now.yml']) {
    assert.ok(PROOF_WORKFLOWS.includes(w), w);
  }
});
