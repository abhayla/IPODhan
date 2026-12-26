import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditRed, comparisonRed, judge, readKnownRed } from '../release-known-red.mjs';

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
