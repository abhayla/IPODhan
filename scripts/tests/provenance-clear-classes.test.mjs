import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { classifyRow, hasContent, witnessValues, tally } from '../lib/provenance-clear-classes.mjs';

const NOW = new Date('2026-12-18T00:00:00Z');
const old = new Date('2026-12-01T00:00:00Z');
const base = { field: 'isin', status: 'LISTED', updatedAt: old, previousValue: null, witnesses: null, receiptCount: 0, childCount: 0 };
const cls = (o) => classifyRow({ ...base, ...o }, NOW).cls;

test('a row with nothing behind it from before the guard is NEVER_HAD_VALUE (safe)', () => {
  const r = classifyRow(base, NOW);
  assert.equal(r.cls, 'NEVER_HAD_VALUE');
  assert.equal(r.verdict, 'SAFE');
});
test('an upcoming IPO cannot have isin, allotment or listing date yet', () => {
  for (const field of ['isin', 'allotmentDate', 'listing_date']) assert.equal(cls({ field, status: 'UPCOMING' }), 'NOT_YET_APPLICABLE');
  assert.equal(cls({ field: 'isin', status: 'CLOSED' }), 'NEVER_HAD_VALUE');
});
test('a value elsewhere (child rows, receipt, witness) means fill first, never clear', () => {
  assert.equal(cls({ field: 'leadManagers', childCount: 2 }), 'FILL_FIRST');
  assert.equal(cls({ receiptCount: 1 }), 'FILL_FIRST');
  assert.equal(cls({ witnesses: [{ source: 'NSE', value: 'INE123', at: 'x' }] }), 'FILL_FIRST');
  assert.equal(classifyRow({ ...base, childCount: 1 }, NOW).verdict, 'UNSAFE');
});
test('empty witnesses do not count as a value', () => {
  assert.equal(cls({ witnesses: [{ source: 'NSE', value: null }, { source: 'BSE', value: '[]' }] }), 'NEVER_HAD_VALUE');
});
test('a previous value means it was erased', () => {
  assert.equal(cls({ previousValue: '2026-11-01' }), 'VALUE_ERASED');
});
test('written in the last 3 days is held, even when the status says not yet applicable', () => {
  const r = classifyRow({ ...base, status: 'UPCOMING', updatedAt: new Date('2026-12-16T00:00:01Z') }, NOW);
  assert.equal(r.cls, 'STILL_WRITTEN');
  assert.equal(r.verdict, 'HOLD');
});
test('unreadable evidence is UNEXPLAINED and unsafe', () => {
  assert.equal(cls({ witnesses: 'oops' }), 'UNEXPLAINED');
  assert.equal(cls({ witnesses: [5] }), 'UNEXPLAINED');
  assert.equal(cls({ updatedAt: null }), 'UNEXPLAINED');
});
test('helpers', () => {
  assert.equal(hasContent('null'), false);
  assert.equal(hasContent('0'), true);
  assert.deepEqual(witnessValues(undefined), []);
  assert.deepEqual(tally([{ cls: 'A', f: 1 }, { cls: 'A', f: 1 }, { cls: 'B', f: 1 }], (i) => i.f)[0], ['A 1', 2]);
});
test('the reading script and workflow can only read (E-fl-lm-repair)', () => {
  const files = ['scripts/ops/provenance-clear-reading.mjs', '.github/workflows/provenance-clear-readings.yml'].map((f) => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8'));
  const [script, wf] = files;
  assert.match(script, /BEGIN READ ONLY/);
  assert.match(script, /ROLLBACK/);
  assert.doesNotMatch(script, /\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER)\b\s/i);
  assert.match(script, /gmp\/i\.test\(field\)/);
  assert.doesNotMatch(wf, /^\s+apply:/m);
});
