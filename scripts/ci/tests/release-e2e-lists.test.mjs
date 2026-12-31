// Requirement 14.8: the two browser-test lists of a release come from a workflow run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildList, incomplete, pack, unpack } from '../release-e2e-lists.mjs';
import { judgeTests } from '../release-d178.mjs';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const SIZE = { chromium: 'desktop', 'phone-360': 'phone' };

// The shape of Playwright's JSON report: file suite > describe suite > spec > one test per project.
function report(tests, { errors = [] } = {}) {
  const specs = new Map();
  for (const [title, project, status, extra = {}] of tests) {
    if (!specs.has(title)) specs.set(title, { title, file: 'a.spec.ts', tests: [] });
    specs.get(title).tests.push({
      projectName: project,
      status: status === 'failed' ? 'unexpected' : status === 'flaky' ? 'flaky' : status === 'passed' ? 'expected' : 'skipped',
      annotations: extra.annotations ?? [],
      results: status === 'none' ? [] : [{ status: status === 'flaky' ? 'passed' : status }],
    });
  }
  return { errors, suites: [{ title: 'a.spec.ts', suites: [{ title: 'Group', specs: [...specs.values()] }] }] };
}
const listing = (tests) => report(tests.map(([t, p, , extra]) => [t, p, 'none', extra]));
const run = (statuses) => Object.keys(SIZE).flatMap((p) => Object.entries(statuses).map(([t, s]) => [t, p, s]));
const make = (sha, tests, opts) => buildList({ run: report(tests, opts), listing: listing(tests), sha });
const judge = (prod, cand, over = {}) => judgeTests({ prod, cand, prodSha: OLD, candidate: NEW, known: [], lastOld: 'none', ...over });

test('a list names each test as the hand run did, at both sizes, for the sha it ran', () => {
  const list = make(NEW, run({ t1: 'passed', t2: 'failed' }));
  assert.equal(list.sha, NEW);
  assert.equal(list.listed, 4);
  assert.deepEqual(list.results[0], { size: 'desktop', name: 'a.spec.ts > Group > t1', status: 'passed' });
  assert.deepEqual([...new Set(list.results.map((r) => r.size))].sort(), ['desktop', 'phone']);
  assert.equal(incomplete(list), null);
});

test('a skip declared in the code is counted, not listed', () => {
  const skip = { annotations: [{ type: 'skip' }] };
  const tests = [...run({ t1: 'passed' }), ['t2', 'chromium', 'skipped', skip]];
  const list = make(NEW, tests);
  assert.equal(list.declared_skipped, 1);
  assert.equal(list.listed, 2);
});

test('a run cut off early is refused: tests the listing names but the report lacks did not run', () => {
  const all = run({ t1: 'passed', t2: 'passed' });
  const cut = buildList({ run: report(all.filter(([t]) => t === 't1')), listing: listing(all), sha: NEW });
  assert.equal(cut.listed, 4);
  assert.equal(cut.results.filter((r) => r.status === 'not-run').length, 2);
  assert.match(incomplete(cut), /2 test\(s\) ran of 4/);
  assert.equal(judge(make(OLD, all), cut).ok, false);
});

test('a run that reported its own errors is refused even when every test has a result', () => {
  const broken = make(NEW, run({ t1: 'passed' }), { errors: [{ message: 'Timed out waiting 6600s for the entire test run' }] });
  assert.match(incomplete(broken), /reported an error/);
  const got = judge(make(OLD, run({ t1: 'passed' })), broken);
  assert.equal(got.ok, false);
  assert.match(got.lines.join('\n'), /the candidate: the run reported an error/);
});

test('a listing that failed to load is not a list', () => {
  const bad = report([], { errors: [{ message: 'SyntaxError in b.spec.ts' }] });
  assert.throws(() => buildList({ run: report(run({ t1: 'passed' })), listing: bad, sha: NEW }), /listing/);
});

test('a test failing on both versions is told apart from one failing only on the new version', () => {
  const prod = make(OLD, run({ t1: 'failed', t2: 'passed' }));
  const got = judge(prod, make(NEW, run({ t1: 'failed', t2: 'failed' })));
  const text = got.lines.join('\n');
  assert.match(text, /newly broken.*desktop \| a\.spec\.ts > Group > t2/);
  assert.match(text, /fails on both, without a cause.*t1/);
  assert.doesNotMatch(text, /newly broken.*t1/);
});

test('both lists travel through a job log and come back unchanged; a cut log is refused', () => {
  const live = make(OLD, run({ t1: 'passed' }));
  const cand = make(NEW, run({ t1: 'failed' }));
  const prefix = (text) => text.split('\n').map((l) => `job\tstep\t2026-12-31T12:00:00.0000000Z ${l}`).join('\n');
  const log = `${prefix(pack('live', live))}\nother noise\n${prefix(pack('candidate', cand))}\n`;
  assert.deepEqual(unpack(log), { live, candidate: cand });
  const lines = log.split('\n');
  lines.splice(2, 1);
  assert.throws(() => unpack(lines.join('\n')), /candidate|live/);
  assert.throws(() => unpack(prefix(pack('live', live))), /no list for candidate/);
});

// production-verification.spec.ts defaults to https://ipodhan.com, which would judge the live site on both sides.
test('the release browser job points every browser test at the version it built', () => {
  const workflow = readFileSync(new URL('../../../.github/workflows/test.yml', import.meta.url), 'utf8');
  const job = workflow.slice(workflow.indexOf('  release-browser:'), workflow.indexOf('\n  lint:'));
  assert.match(job, /Run the browser tests to the end[\s\S]*PROD_BASE_URL: http:\/\/localhost:3000/);
});
