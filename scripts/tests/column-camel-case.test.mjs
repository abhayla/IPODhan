import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { columnToCamelCase } from '../lib/column-camel-case.mjs';
import { toCamel } from '../lib/pull-write-noop-checks.mjs';

test('digit columns drop the underscore like the writer', () => {
  assert.equal(columnToCamelCase('ronw_weighted_3y'), 'ronwWeighted3y');
  assert.equal(columnToCamelCase('issues_3y'), 'issues3y');
  assert.equal(columnToCamelCase('lock_in_50_percent_date'), 'lockIn50PercentDate');
  assert.equal(columnToCamelCase('issue_size'), 'issueSize');
});

test('pull-write-noop-checks toCamel uses the shared rule', () => {
  assert.equal(toCamel('ronw_weighted_3y'), 'ronwWeighted3y');
});

test('same rule as packages/shared columnToCamelCase (source text)', () => {
  const src = readFileSync(new URL('../../packages/shared/src/utils/duplicate-ipo-merge.ts', import.meta.url), 'utf8');
  assert.match(src, /column\.replace\(\/_\(\[a-z0-9\]\)\/g/);
});

test('no detection script keeps the old /_([a-z])/ rule', () => {
  for (const f of ['lib/pull-write-noop-checks.mjs', 'audit-detection-floor.mjs', 'ops/walk-proof.mjs', 'assert-merge-log-restores.mjs']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.ok(!src.includes('/_([a-z])/g'), `${f} still uses the old rule`);
  }
});

import { fieldNameToColumn, DIGIT_AFTER_UNDERSCORE_COLUMNS } from '../lib/column-camel-case.mjs';

test('fieldNameToColumn inverts digit columns and matches the shared list', () => {
  assert.equal(fieldNameToColumn('ronwWeighted3y'), 'ronw_weighted_3y');
  assert.equal(fieldNameToColumn('issueSize'), 'issue_size');
  assert.equal(fieldNameToColumn('rank1Source'), 'rank1_source');
  const src = readFileSync(new URL('../../scraper/src/config/field-name-case.ts', import.meta.url), 'utf8');
  for (const [k, v] of Object.entries(DIGIT_AFTER_UNDERSCORE_COLUMNS)) assert.ok(src.includes(`${k}: '${v}'`), k);
  for (const [k, v] of Object.entries(DIGIT_AFTER_UNDERSCORE_COLUMNS)) assert.equal(columnToCamelCase(v), k);
});

test('no detection script keeps the old camel-to-snake regex without the digit list', () => {
  for (const f of ['lib/pull-noblank-checks.mjs', 'lib/doc-yield-checks.mjs', 'lib/provenance-clear-classes.mjs', 'lib/detection-floor-checks.mjs', 'ops/walk-proof.mjs', 'ops/field-trace-reading.mjs', 'ops/provenance-clear-reading.mjs', 'lib/repair-invariants/provenance-parent-not-null.mjs']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.ok(!src.includes('replace(/[A-Z]/g, (m) =>'), `${f} still has its own snake_case rule`);
  }
});
