// Mutation-proof self-test for the KNOWN_GATED_TYPE_DRIFT exact-match
// predicate (T-405 L1). Run: npx tsx --test scripts/tests/known-gated-type-drift.test.ts
//
// L1 fix: isKnownGatedDrift() used to match on table.column PREFIX only, so
// ANY future type drift on one of the 11 gated columns would be silently
// ignored in CI — including a drift that has nothing to do with the
// already-approved widening. These tests pin the exact-match behavior: only
// the EXACT registered (table, column, expected, actual) tuple is gated;
// same column + different actual type, or an unrelated column, still fails.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isKnownGatedDrift, KNOWN_GATED_TYPE_DRIFT, type Drift } from '../assert-schema-drift';

// The live registry is empty since C3 was promoted into the journal (2026-12-06), so the
// exact-match semantics are pinned against a fixture registry of the same shape.
const FIXTURE: typeof KNOWN_GATED_TYPE_DRIFT = [
  { tableName: 'listing_performance', columnName: 'listing_price', expected: 'numeric(10,2)', actual: 'numeric(32,0)', gatedFile: '_gated/FIXTURE.sql' },
  { tableName: 'listing_performance', columnName: 'current_gain_percent', expected: 'numeric(7,2)', actual: 'numeric(5,2)', gatedFile: '_gated/FIXTURE.sql' },
];

test('C3 is promoted: the live registry no longer tolerates the pre-widen listing_performance types', () => {
  const drift: Drift = {
    kind: 'COLUMN_TYPE_MISMATCH',
    detail: '"listing_performance.listing_price" expects numeric(10,2), live column is numeric(32,0)',
  };
  assert.equal(isKnownGatedDrift(drift), false);
  assert.equal(KNOWN_GATED_TYPE_DRIFT.some((g) => g.gatedFile.includes('C3_')), false);
});

test('an exact gated finding (from evidence/T-405/after-drift.txt) is ignored', () => {
  const gated = FIXTURE[0]; // listing_performance.listing_price
  const drift: Drift = {
    kind: 'COLUMN_TYPE_MISMATCH',
    detail: `"${gated.tableName}.${gated.columnName}" expects ${gated.expected}, live column is ${gated.actual}`,
  };
  assert.equal(isKnownGatedDrift(drift, FIXTURE), true);
});

test('every registered entry round-trips as gated', () => {
  for (const g of FIXTURE) {
    const drift: Drift = {
      kind: 'COLUMN_TYPE_MISMATCH',
      detail: `"${g.tableName}.${g.columnName}" expects ${g.expected}, live column is ${g.actual}`,
    };
    assert.equal(isKnownGatedDrift(drift, FIXTURE), true, `expected ${g.tableName}.${g.columnName} to be gated`);
  }
});

test('same gated column but a DIFFERENT actual type is NOT ignored', () => {
  const gated = FIXTURE[0]; // listing_performance.listing_price, registered actual numeric(32,0)
  const drift: Drift = {
    kind: 'COLUMN_TYPE_MISMATCH',
    detail: `"${gated.tableName}.${gated.columnName}" expects ${gated.expected}, live column is numeric(8,4)`,
  };
  assert.equal(isKnownGatedDrift(drift, FIXTURE), false);
});

test('same gated column but a DIFFERENT expected type is NOT ignored', () => {
  const gated = FIXTURE[0];
  const drift: Drift = {
    kind: 'COLUMN_TYPE_MISMATCH',
    detail: `"${gated.tableName}.${gated.columnName}" expects numeric(12,4), live column is ${gated.actual}`,
  };
  assert.equal(isKnownGatedDrift(drift, FIXTURE), false);
});

test('an unrelated column is NOT ignored', () => {
  const drift: Drift = {
    kind: 'COLUMN_TYPE_MISMATCH',
    detail: `"ipos.registrar" expects varchar(255), live column is varchar(100)`,
  };
  assert.equal(isKnownGatedDrift(drift, FIXTURE), false);
});

test('a non-COLUMN_TYPE_MISMATCH kind is never gated even with a matching detail string', () => {
  const gated = FIXTURE[0];
  const drift: Drift = {
    kind: 'MISSING_COLUMN',
    detail: `"${gated.tableName}.${gated.columnName}" expects ${gated.expected}, live column is ${gated.actual}`,
  };
  assert.equal(isKnownGatedDrift(drift, FIXTURE), false);
});
