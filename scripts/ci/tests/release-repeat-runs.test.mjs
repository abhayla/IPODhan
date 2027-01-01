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

// P2587-1: the total share is not enough, failures can move from one way to another.
test('one way failing clearly more often stops, although the total share does not (17+1 against 1+17)', () => {
  const r = judge({ prod: [...times(17, click), denied], cand: [click, ...times(17, denied)] });
  assert.equal(r.accepted.size, 0);
  assert.match(r.problems.join('\n'), /one way of failing is clearly worse: production 1 of 100, candidate 17 of 100 .*SecurityError/);
  assert.doesNotMatch(r.problems.join('\n'), /the new version is clearly worse/);
});

// P2587-2: all text of a report is compared.
const assertion =
  ({ received = '3', log = ['9 × unexpected value "3"'], after = '', second = '' } = {}) =>
  (root) => `    Error: expect(locator).toHaveCount(expected) failed

    Expected: 10
    Received: ${received}

    Call log:
${log.map((l) => `      ${l}`).join('\n')}

      > 12 |     await expect(cards).toHaveCount(10);
        at ${root}/tests/e2e/p.spec.ts:12:26
${second}
    attachment #1: screenshot (image/png) ────
    test-results/p-x/test-failed-1.png
    ────────────────
${after}`;
const otherWay = (cand, full) => {
  const r = judge({ prod: times(17, assertion()), cand, full: full ?? [assertion()] });
  assert.equal(r.accepted.size, 0);
  assert.match(r.problems.join('\n'), /seen only on the new version/);
};

test('another Received value, a second error and text after the first attachment are each another way', () => {
  otherWay([...times(12, assertion()), assertion({ received: '0' })]);
  otherWay([...times(12, assertion()), assertion({ second: '\n    Error: a page error in teardown\n' })]);
  otherWay([...times(12, assertion()), assertion({ after: '\n    Error: console showed a crash\n' })]);
  otherWay(times(13, assertion()), [(root) => `${assertion()(root)}\n    Retry #1 ───────\n\n${assertion({ received: '0' })(root)}`]);
});

test('what differs from run to run by nature does not make a report unique', () => {
  const noisy = (n) =>
    assertion({
      log: [
        `${n} × locator resolved to <div id=":r${n}:" data-id="7f3a9c1e-0b2d-4c5e-9f10-a1b2c3d4e5f${n}">`,
        '- unexpected value "3"',
        `- waiting ${n}00ms`,
        ...(n % 2 ? ['- waiting for" 3" navigation to finish...', '- navigated to "3"'] : []),
      ],
      after: `    at 2027-01-0${n}T10:1${n}:00.000Z stamp 17672000000${n}0\n`,
    });
  const r = judge({ prod: [noisy(1), noisy(2), noisy(3)], cand: [noisy(4), noisy(5)], full: [(root) => `${noisy(6)(root)}\n    Retry #1 ───────\n\n${noisy(7)(root)}`] });
  assert.deepEqual(r.problems, []);
  assert.equal(r.lines[0].match(/\(production /g).length, 1);
});

// A real report of 1 Jan 2027 (search.spec.ts, 200 runs on each version). The browser was caught on a blank page or
// on the dashboard; how many polls fit in the timeout and whether a navigation was still on the way vary by run.
const real = (url, polls, navigating) => (root) => `    Error: expect(page).toHaveURL(expected) failed

    Expected pattern: /search=tech/
    Received string:  "${url}"
    Timeout: 5000ms

    Call log:
      - Expect "toHaveURL" with timeout 5000ms
${navigating ? `        - waiting for" ${url}" navigation to finish...\n        - navigated to "${url}"\n` : ''}        ${polls} × unexpected value "${url}"


      282 |
      283 |     // Search should still be in URL
    > 284 |     await expect(page).toHaveURL(/search=tech/);
          |                        ^
      285 |   });
        at ${root}/tests/e2e/p.spec.ts:284:24
`;
const BLANK = 'about:blank';
const DASH = 'http://localhost:3000/dashboard';
const mixed = (blank, dash) => [
  ...Array.from({ length: blank }, (_, i) => real(BLANK, 8 + (i % 2), false)),
  ...Array.from({ length: dash }, (_, i) => real(DASH, 7 + (i % 3), i % 2 === 0)),
];

test('real reports: the same two ways are accepted when neither share is clearly higher', () => {
  const r = judge({ prod: mixed(10, 35), cand: mixed(10, 28), full: [real(DASH, 9, true)] });
  assert.deepEqual(r.problems, []);
  assert.equal(r.lines[0].match(/\(production /g).length, 2);
  assert.match(r.lines[0], /Received string: {2}"about:blank" \(production 10, new 10/);
});

test('real reports: a clearly higher total share still stops, and the way that rose is named', () => {
  const r = judge({ prod: mixed(21, 17), cand: mixed(28, 29), full: [real(DASH, 9, true)] });
  assert.match(r.problems.join('\n'), /the new version is clearly worse: production 38 of 100 failed, candidate 57 of 100/);
  assert.match(r.problems.join('\n'), /one way of failing is clearly worse: production 17 of 100, candidate 29 of 100 .*dashboard/);
});

// Review 20270101-R-PR2627-1.
test('a navigation to an address the report does not otherwise show is another way (P2627-1)', () => {
  const lands = (url) => (root) => `    Error: locator.click: Test timeout of 30000ms exceeded.
    Call log:
      - waiting for locator('a')
      - navigated to "${url}"

        at ${root}/tests/e2e/p.spec.ts:12:26
`;
  const r = judge({ prod: times(17, lands('http://x/ipos')), cand: times(13, lands('http://x/ipos')), full: [lands('http://x/login?error=500')] });
  assert.equal(r.accepted.size, 0);
  assert.match(r.problems.join('\n'), /seen only on the new version: .*login\?error=500/);
});

test("console output that follows a report is no part of it (P2627-2)", () => {
  const noisy = (root) => `${assertion()(root)}\n[chromium] › tests/e2e/other.spec.ts:3:1 › Other › logs\nAfter reload: Apex Food\n\nChecking navigation menu...`;
  const r = judge({ prod: times(17, assertion()), cand: times(13, assertion()), full: [noisy] });
  assert.deepEqual(r.problems, []);
});

test('a loop index is not another way, a time in Expected or Received is (P2627-3, -4)', () => {
  const nth = (i) => assertion({ log: [`- waiting for locator('li').nth(${i})`] });
  assert.deepEqual(judge({ prod: times(17, nth(1)), cand: times(13, nth(2)), full: [nth(3)] }).problems, []);
  otherWay([...times(12, assertion()), assertion({ received: '2027-01-01T05:30:00Z' })]);
  const at = (t) => assertion({ received: t });
  const shifted = judge({ prod: times(17, at('2027-01-01T00:00:00Z')), cand: times(13, at('2027-01-01T05:30:00Z')), full: [at('2027-01-01T00:00:00Z')] });
  assert.equal(shifted.accepted.size, 0);
});

test('a measured number against a bound is not another way (P2627-5)', () => {
  const slow = (ms) => (root) => assertion({ received: `  ${ms}`, log: [] })(root).replace('Expected: 10', 'Expected: < 3000');
  assert.deepEqual(judge({ prod: [slow(3100), slow(3200)], cand: [slow(3300), slow(3400)], full: [slow(5000)] }).problems, []);
});
