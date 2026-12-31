// The repeat-run rule (D178): a test may fail in several ways, but every way the new version fails must also be seen
// on production. Run: node --test scripts/ci/tests/release-repeat-runs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeRepeatRuns } from '../release-repeat-runs.mjs';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const NAME = 'saves the profile';
const KEY = `desktop | p.spec.ts > Profile > ${NAME}`;
const TITLE = `[chromium] › tests/e2e/p.spec.ts:7:7 › Profile › ${NAME}`;

const click = (root) => `    Error: locator.click: Test timeout of 30000ms exceeded.
      - waiting for locator('article').nth(2)

      > 12 |     await cards.nth(i).click();
        at ${root}/tests/e2e/p.spec.ts:12:26
`;
// As page.evaluate reports it: a stack, no source line.
const denied = (root, at = '19:32') => `    Error: page.evaluate: SecurityError: Failed to read the 'localStorage' property from 'Window'.
        at UtilityScript.evaluate (<anonymous>:292:16)
        at ${root}/tests/e2e/p.spec.ts:${at}
`;

const report = (n, body, root) => `  ${n}) ${TITLE} ──────

${body(root)}
    attachment #1: screenshot (image/png) ────
    test-results/p-repeat${n}/test-failed-1.png

[18/100] ${TITLE}
`;

function log(sha, runs, bodies, { root = `/home/${sha[0]}/co/web`, finished = true } = {}) {
  const reports = bodies.map((b, i) => report(i + 1, b, root)).join('\n');
  const tail = finished ? `  ${bodies.length} failed\n  ${runs - bodies.length} passed (1.0m)\n` : '';
  return `E2E-SHA ${sha}\n\nRunning ${runs} tests using 3 workers\n[1/${runs}] ${TITLE}\n${reports}${tail}`;
}

const times = (n, body) => Array.from({ length: n }, () => body);

function judge({ prod, cand, full = [click], prodOpts, candOpts }) {
  const files = {
    prod: log(OLD, 100, prod, prodOpts),
    cand: log(NEW, 100, cand, candOpts),
    full: log(NEW, 1000, full, candOpts),
  };
  const input = { tests: [{ test: KEY, cause: 'c', row: 'r', owner: 'o', full_run_log: 'full', logs: { [OLD]: ['prod'], [NEW]: ['cand'] } }] };
  return judgeRepeatRuns({ input, broken: [KEY], prodSha: OLD, candidate: NEW, read: (f) => files[f] });
}
const accepted = (r) => r.accepted.has(KEY) && r.problems.length === 0;

test('two ways of failing, both seen on both versions, are accepted and each is named (31 Dec: 17+2 against 13+2)', () => {
  const r = judge({ prod: [...times(17, click), ...times(2, denied)], cand: [...times(13, click), ...times(2, denied)] });
  assert.deepEqual(r.problems, []);
  assert.ok(accepted(r));
  assert.match(r.lines[0], /production 19 of 100 failed, candidate 15 of 100/);
  assert.match(r.lines[0], /click\(\); \(production 17, new 14 incl\. the full run\)/);
  assert.match(r.lines[0], /unreadable report: .*SecurityError.*\(production 2, new 2 incl/);
});

test('a way of failing seen only on the new version stops, in the repeat runs or in the full run', () => {
  const other = (root) => click(root).replace("locator('article')", "locator('table')");
  for (const r of [judge({ prod: times(17, click), cand: [...times(13, click), other] }), judge({ prod: times(17, click), cand: times(13, click), full: [other] })]) {
    assert.equal(r.accepted.size, 0);
    assert.match(r.problems.join('\n'), /seen only on the new version: .*locator\('table'\)/);
  }
});

test('a report without a source line is a way of its own, matched only on its whole text', () => {
  const absent = judge({ prod: times(17, click), cand: [...times(13, click), denied] });
  assert.equal(absent.accepted.size, 0);
  assert.match(absent.problems.join('\n'), /seen only on the new version: unreadable report: .*SecurityError/);
  const moved = judge({ prod: [...times(17, click), denied], cand: [...times(13, click), (root) => denied(root, '25:1')] });
  assert.equal(moved.accepted.size, 0);
  assert.match(moved.problems.join('\n'), /seen only on the new version: unreadable report/);
  // Only on production is no fault of the new version.
  assert.ok(accepted(judge({ prod: [...times(17, click), denied], cand: times(13, click) })));
});

test('a report with nothing in it is refused', () => {
  const r = judge({ prod: [...times(17, click), () => ''], cand: times(13, click) });
  assert.match(r.problems.join('\n'), /nothing in it to compare/);
});

test('unfinished runs of production are refused', () => {
  const r = judge({ prod: times(17, click), cand: times(13, click), prodOpts: { finished: false } });
  assert.equal(r.accepted.size, 0);
  assert.match(r.problems.join('\n'), /do not add up/);
});

test('a clearly higher failure share still stops, whatever the ways', () => {
  const r = judge({ prod: [click, denied], cand: [...times(20, click), denied] });
  assert.equal(r.accepted.size, 0);
  assert.match(r.problems.join('\n'), /clearly worse/);
});
