import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditRed, comparisonRed, judge, readKnownRed } from '../release-known-red.mjs';
import { judgeAuditFailures, judgeRollback, judgeSecretScan, judgeSiteFailures, judgeTests } from '../release-d178.mjs';

const entry = (item, check = 'comparison', over = {}) => ({ check, item, cause: 'why', row: 'E-x', owner: 'Coordinator', ...over });
const guard = (extra = []) => [
  'Against baseline /root/x.json: 1 NEW, 0 CHANGED',
  '  NEW  closeDate differ | a-ipo',
  'BASELINE FAIL: 1 failing item(s) are NEW or CHANGED since the last accepted run (each named above)',
  'Against https://ipodhan.com (measured now): 2 item(s) worse',
  '  WORSE closeDate differ | a-ipo (A (B) IPO)',
  '  WORSE invariant issuer_address_blank | b-ltd (b-ltd)',
  'NO-WORSE FAIL: https://staging.ipodhan.com fails on 2 item(s) that https://ipodhan.com does not (each named above)',
  ...extra,
];
const names = ['closeDate differ | a-ipo', 'invariant issuer_address_blank | b-ltd'];

test('a red comparison passes only when every red item is listed', () => {
  const red = comparisonRed(guard());
  assert.deepEqual({ items: red.items, problems: red.problems }, { items: names, problems: [] });
  assert.equal(red.moved.size, 0);
  assert.equal(judge('comparison', red, names.map((n) => entry(n))).ok, true);
  const missing = judge('comparison', red, [entry(names[0])]);
  assert.equal(missing.ok, false);
  assert.match(missing.lines.join('\n'), /NOT on the known list: invariant issuer_address_blank \| b-ltd/);
});

test('a duplicate page item keeps its page number', () => {
  assert.deepEqual(comparisonRed(['  NEW  invariant duplicate_reference_page | page 2522']).items, ['invariant duplicate_reference_page | page 2522']);
});

test('a listed item without a cause, a row or an owner is a NO-GO', () => {
  for (const field of ['cause', 'row', 'owner']) {
    const list = [entry(names[0], 'comparison', { [field]: ' ' }), entry(names[1])];
    assert.equal(judge('comparison', comparisonRed(guard()), list).ok, false);
  }
});

test('an entry for the audit does not excuse the comparison', () => {
  assert.equal(judge('comparison', comparisonRed(guard()), names.map((n) => entry(n, 'audit'))).ok, false);
});

test('a comparison whose failures cannot all be named is never accepted', () => {
  const list = names.map((n) => entry(n));
  for (const extra of [['COVERAGE FAIL: compared less'], ['GUARD ERROR: x'], ['  NEW-IPO c-ipo (C): 2 failing item(s): x, y']]) {
    assert.equal(judge('comparison', comparisonRed(guard(extra)), list).ok, false, extra[0]);
  }
  const cut = guard().filter((l) => !l.includes('b-ltd'));
  assert.equal(judge('comparison', comparisonRed(cut), list).ok, false);
  assert.equal(judge('comparison', comparisonRed(['Against x']), list).ok, false);
});

const auditLog = (violations, printed) => [
  `  [FAIL] lot x cap                    violations: ${violations}`,
  ...printed.map((n) => `         - "${n}" \u2014 MAINBOARD minimum`),
  '  [PASS] ISIN format                  violations: 0',
  'AUDIT_COVERAGE_EXIT=1',
  `  [FAIL] lot x cap                    violations: 1`,
  '         - "A LTD" \u2014 MAINBOARD minimum',
  'AUDIT_SUBSTANCE_EXIT=1',
].join('\n');

test('audit offenders are named per check, across both audits', () => {
  const red = auditRed(auditLog(2, ['A LTD', 'B LTD']), ['coverage: lot x cap', 'substance: lot x cap']);
  assert.deepEqual({ items: red.items, problems: red.problems }, { items: ['lot x cap | A LTD', 'lot x cap | B LTD'], problems: [] });
  assert.equal(judge('audit', red, red.items.map((i) => entry(i, 'audit', { site: red.moved.get(i) }))).ok, true);
});

test('an audit that prints fewer names than violations is never accepted', () => {
  const red = auditRed(auditLog(7, ['A LTD', 'B LTD']), ['coverage: lot x cap']);
  assert.equal(judge('audit', red, red.items.map((i) => entry(i, 'audit'))).ok, false);
  assert.match(red.problems.join(), /names 2 of 7/);
});

test('a failed audit check with no names is never accepted', () => {
  const log = '  [FAIL] g_duplicate_identity \u2014 2 group(s)\nAUDIT_COVERAGE_EXIT=1\nAUDIT_SUBSTANCE_EXIT=0';
  assert.equal(judge('audit', auditRed(log, ['coverage: g_duplicate_identity']), []).ok, false);
});

test('the list is read from the exported tracker row, and a row without it is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'known-'));
  const file = join(dir, 'row.jsonl');
  writeFileSync(file, `${JSON.stringify({ id: 'E-r', data: { known_red: [entry('x')] } })}\n`);
  assert.equal(readKnownRed(file).length, 1);
  writeFileSync(file, `${JSON.stringify({ id: 'E-r', data: {} })}\n`);
  assert.throws(() => readKnownRed(file), /no known_red list/);
  assert.deepEqual(readKnownRed(undefined), []);
});

test('a moved wrong value is a NO-GO unless the entry names the value the site shows now', () => {
  const red = comparisonRed([
    '  CHANGED closeDate differ | a-ipo: site value was 1.24, now 9999',
    'BASELINE FAIL: 1 failing item(s) are NEW or CHANGED since the last accepted run (each named above)',
  ]);
  const item = 'closeDate differ | a-ipo';
  const stale = judge('comparison', red, [entry(item)]);
  assert.equal(stale.ok, false);
  assert.match(stale.lines.join('\n'), /value moved to 9999.*closeDate differ \| a-ipo/);
  assert.equal(judge('comparison', red, [entry(item, 'comparison', { site: '1.24' })]).ok, false);
  const named = judge('comparison', red, [entry(item, 'comparison', { site: '9999' })]);
  assert.equal(named.ok, true);
  assert.match(named.lines[0], /now 9999/);
});

test('two offenders with one name in one audit check cannot be accepted', () => {
  const log = ['[FAIL] lot check violations: 2', '    - "A" \u2014 lot 5', '    - "A" \u2014 lot 99999'].join('\n');
  const red = auditRed(log, ['coverage: lot check']);
  assert.match(red.problems.join('\n'), /names "A" more than once/);
  assert.equal(judge('audit', red, [entry('lot check | A', 'audit')]).ok, false);
});

const printed = (line) => comparisonRed([
  'SITE VALUES: printed with each NEW and WORSE item',
  line,
  'BASELINE FAIL: 1 failing item(s) are NEW or CHANGED since the last accepted run (each named above)',
]);

test('a new or worse item whose wrong value moved is a NO-GO', () => {
  for (const kind of ['NEW  ', 'WORSE ']) {
    const item = 'closeDate differ | a-ipo';
    const red = comparisonRed(['SITE VALUES: printed', `  ${kind}${item} (A (B) IPO) [site: "2026-10-09"]`,
      kind === 'NEW  ' ? 'BASELINE FAIL: 1 failing item(s) are NEW or CHANGED' : 'NO-WORSE FAIL: s fails on 1 item(s) that p does not']);
    assert.equal(judge('comparison', red, [entry(item)]).ok, false, kind);
    assert.equal(judge('comparison', red, [entry(item, 'comparison', { site: '2026-10-01' })]).ok, false, kind);
    const same = judge('comparison', red, [entry(item, 'comparison', { site: '2026-10-09' })]);
    assert.equal(same.ok, true, kind);
    assert.match(same.lines[0], /now 2026-10-09/);
  }
});

test('when the run prints values, a differing or invariant item without one is a NO-GO', () => {
  for (const item of ['closeDate differ | a-ipo', 'invariant lot_economics_window | a-ltd']) {
    const red = printed(`  NEW  ${item}`);
    assert.equal(judge('comparison', red, [entry(item, 'comparison', { site: 'x' })]).ok, false, item);
  }
  const blank = 'ofsIssueCr blank | a-ipo';
  assert.equal(judge('comparison', printed(`  NEW  ${blank}`), [entry(blank)]).ok, true);
});

test('a run from a release that prints no values says the reviewer must compare them', () => {
  const judged = judge('comparison', comparisonRed(guard()), names.map((n) => entry(n)));
  assert.equal(judged.ok, true);
  for (const line of judged.lines) assert.match(line, /VALUE NOT CHECKED/);
});

test('an audit offender whose printed value moved is a NO-GO', () => {
  const log = (price) => ['[FAIL] one price violations: 1', `    - "A" \u2014 stored price ${price}`].join('\n');
  const known = [entry('one price | A', 'audit', { site: 'stored price 21' })];
  assert.equal(judge('audit', auditRed(log(21), ['coverage: one price']), known).ok, true);
  const moved = judge('audit', auditRed(log(9999), ['coverage: one price']), known);
  assert.equal(moved.ok, false);
  assert.match(moved.lines.join('\n'), /value moved to stored price 9999/);
  assert.equal(judge('audit', auditRed(log(21), ['coverage: one price']), [entry('one price | A', 'audit')]).ok, false);
});

// D178 (owner, 26 Dec 2026): failed code tests at a release.
const PROD_SHA = 'a'.repeat(40);
const NEW_SHA = 'b'.repeat(40);
const res = (name, status, size = 'desktop') => ({ size, name, status });
const list = (sha, results, over = {}) => ({ sha, listed: results.length, declared_skipped: 0, results, ...over });
const both = (name, status) => [res(name, status), res(name, status, 'phone')];
const tests = (prod, cand, over = {}) => judgeTests({ prod: list(PROD_SHA, prod), cand: list(NEW_SHA, cand), prodSha: PROD_SHA, candidate: NEW_SHA, known: [], lastOld: 'none', ...over });
const testEntry = (name, over = {}) => entry(`desktop | ${name}`, 'tests', over);

test('a test that passes on production and fails on the new version stops, even when listed', () => {
  const got = tests(both('t1', 'passed'), [res('t1', 'failed'), res('t1', 'passed', 'phone')], { known: [testEntry('t1')] });
  assert.equal(got.ok, false);
  assert.match(got.lines.join('\n'), /newly broken.*desktop \| t1/);
  assert.equal(tests(both('t1', 'flaky'), both('t1', 'failed')).ok, false);
});

test('a failing test that production never ran stops', () => {
  assert.equal(tests(both('t1', 'passed'), [...both('t1', 'passed'), ...both('t2', 'failed')]).ok, false);
});

test('a test failing on both passes only with a cause, an owner and a row, and may be listed as a group', () => {
  const runs = [both('t1', 'failed'), both('t1', 'failed')];
  assert.equal(tests(...runs).ok, false);
  assert.equal(tests(...runs, { known: [testEntry('t1')] }).ok, false);
  const group = { ...testEntry('t1'), item: undefined, items: ['desktop | t1', 'phone | t1'] };
  const got = tests(...runs, { known: [group] });
  assert.equal(got.ok, true);
  assert.match(got.lines.join('\n'), /old failing tests: 2/);
  assert.equal(tests(...runs, { known: [{ ...group, owner: '' }] }).ok, false);
});

test('a test that never ran is not a pass', () => {
  const ok = both('t1', 'passed');
  assert.equal(tests(ok, ok).ok, true);
  assert.equal(tests(ok, ok, { prod: null }).ok, false);
  assert.equal(tests(ok, ok, { cand: null }).ok, false);
  assert.equal(tests(ok, ok, { cand: list(PROD_SHA, ok) }).ok, false);
  assert.equal(tests(ok, ok, { prod: list(NEW_SHA, ok) }).ok, false);
  assert.equal(tests(ok, ok, { cand: list(NEW_SHA, ok, { listed: 3 }) }).ok, false);
  assert.equal(tests(ok, [res('t1', 'passed'), res('t1', 'not-run', 'phone')]).ok, false);
  assert.equal(tests(ok, [res('t1', 'passed'), res('t1', 'skipped', 'phone')]).ok, false);
  assert.equal(tests(ok, [res('t1', 'passed')]).ok, false, 'one size only');
  assert.equal(tests(ok, [...ok, res('t1', 'passed')]).ok, false, 'one name twice');
  assert.equal(tests([...ok, ...both('t2', 'passed')], ok).ok, false, 'passed on production, absent on the new version');
  assert.equal(tests(ok, list(NEW_SHA, []).results).ok, false, 'empty list');
});

test('the old list may only shrink against the last release', () => {
  const runs = [both('t1', 'failed'), both('t1', 'failed')];
  const known = [testEntry('t1'), entry('phone | t1', 'tests')];
  const last = (items, candidate = PROD_SHA) => ({ candidate, items });
  assert.equal(tests(...runs, { known, lastOld: undefined }).ok, false, 'no last list given');
  const same = tests(...runs, { known, lastOld: last(['desktop | t1', 'phone | t1', 'desktop | gone']) });
  assert.equal(same.ok, true);
  assert.match(same.lines.join('\n'), /old failing tests: 2 \(last release 3\)/);
  assert.equal(tests(...runs, { known, lastOld: last(['desktop | t1']) }).ok, false);
  assert.equal(tests(...runs, { known, lastOld: last([]) }).ok, false);
  assert.equal(tests(...runs, { known, lastOld: last(['desktop | t1', 'phone | t1'], NEW_SHA) }).ok, false, 'a list of another release');
  assert.deepEqual(same.old, ['desktop | t1', 'phone | t1']);
});

const auditRuns178 = (price) => {
  const log = ['[FAIL] one price violations: 1', `    - "A" \u2014 stored price ${price}`, 'AUDIT_COVERAGE_EXIT=1', 'AUDIT_SUBSTANCE_EXIT=0'].join('\n');
  return { log, failures: new Map([['coverage: one price', 1]]) };
};

test('an audit item failing on both sites needs cause, owner and row, matched by name and value', () => {
  const staging = auditRuns178(21);
  const judged = (known) => judgeAuditFailures(staging.failures, staging.failures, staging.log, known);
  assert.equal(judged([]).ok, false);
  assert.equal(judged([entry('one price | A', 'audit', { site: 'stored price 74' })]).ok, false);
  assert.equal(judged([entry('one price | A', 'audit', { site: 'stored price 21' })]).ok, true);
  assert.equal(judgeAuditFailures(new Map(), staging.failures, '', []).ok, true);
});

test('a public-site audit failure on both sites needs a listed entry with the same value', () => {
  const same = new Map([['robots', '2 rows: a, b']]);
  assert.equal(judgeSiteFailures(same, same, []).ok, false);
  assert.equal(judgeSiteFailures(same, same, [entry('robots', 'audit-prod', { site: '2 rows: a, c' })]).ok, false);
  assert.equal(judgeSiteFailures(same, same, [entry('robots', 'audit-prod', { site: '2 rows: a, b' })]).ok, true);
  assert.equal(judgeSiteFailures(same, new Map(), [entry('robots', 'audit-prod', { site: '2 rows: a, b' })]).ok, false, 'new on staging');
});

test('the secret scan must have passed on every PR head', () => {
  assert.equal(judgeSecretScan([{ number: 1, runs: [{ conclusion: 'success' }] }]).ok, true);
  assert.equal(judgeSecretScan([{ number: 1, runs: [] }]).ok, false);
  assert.equal(judgeSecretScan([{ number: 1, runs: [{ conclusion: 'failure' }] }]).ok, false);
  assert.equal(judgeSecretScan([{ number: 1, runs: [{ conclusion: 'success' }, { conclusion: 'failure' }] }]).ok, true, 'the newest run is read first');
  assert.equal(judgeSecretScan([]).ok, false);
});

test('rollback: what can be checked without touching production, and what stays unchecked', () => {
  const ok = { ancestor: true, branches: ['release/prod-x'], migrations: [{ file: 'm.sql', sql: 'ALTER TABLE a ADD COLUMN b int; -- DROP TABLE a\nDROP INDEX i;' }] };
  const got = judgeRollback(ok);
  assert.equal(got.ok, true);
  assert.match(got.lines.join('\n'), /NOT checked/);
  assert.equal(judgeRollback({ ...ok, ancestor: false }).ok, false);
  assert.equal(judgeRollback({ ...ok, branches: [] }).ok, false);
  for (const sql of ['DROP TABLE a;', 'ALTER TABLE a DROP COLUMN b;', 'ALTER TABLE a RENAME COLUMN b TO c;', 'ALTER TABLE a ALTER COLUMN b SET DATA TYPE text;', 'ALTER TABLE a ALTER COLUMN b SET NOT NULL;', 'DELETE FROM a;']) {
    assert.equal(judgeRollback({ ...ok, migrations: [{ file: 'm.sql', sql }] }).ok, false, sql);
  }
});

test('a test that ran on production and was skipped or dropped on the candidate stops, passed or failed', () => {
  for (const status of ['passed', 'failed']) {
    const prod = [...both('t', 'passed'), ...both('u', status)];
    const known = [{ ...testEntry('u'), item: undefined, items: ['desktop | u', 'phone | u'] }];
    for (const cand of [[...both('t', 'passed'), ...both('u', 'skipped')], both('t', 'passed')]) {
      const got = tests(prod, cand, { known, cand: list(NEW_SHA, cand, { listed: 2 }) });
      assert.equal(got.ok, false, `${status} on production`);
      assert.match(got.lines.join('\n'), /never ran on the candidate: desktop \| u/);
      assert.match(got.lines.join('\n'), /fixed since production: 0/);
    }
  }
});

test('the brief names each accepted old failure with its row, owner and cause', () => {
  const runs = [both('t1', 'failed'), both('t1', 'failed')];
  const got = tests(...runs, { known: [testEntry('t1'), entry('phone | t1', 'tests', { row: 'E-y' })] });
  assert.match(got.lines.join('\n'), /old failure desktop \| t1 \(E-x, Coordinator: why\)/);
  assert.match(got.lines.join('\n'), /old failure phone \| t1 \(E-y, Coordinator: why\)/);
});
