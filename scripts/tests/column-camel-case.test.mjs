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
