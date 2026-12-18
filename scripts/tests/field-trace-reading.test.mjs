import test from 'node:test';
import assert from 'node:assert/strict';
import { validateInputs } from '../ops/field-trace-reading.mjs';

const ok = { SLUG: 'dhanwel-hybrid-seeds-ltd', FIELD: 'leadManagers', FROM_UTC: '2026-12-16T19:00:00Z', TO_UTC: '2026-12-16T20:00:00Z' };

test('accepts a plain slug, field and UTC window', () => {
  assert.deepEqual(validateInputs(ok), { slug: ok.SLUG, field: ok.FIELD, from: ok.FROM_UTC, to: ok.TO_UTC });
});
test('refuses anything that could reach the shell or SQL', () => {
  assert.throws(() => validateInputs({ ...ok, SLUG: "x'; drop table ipos;--" }), /REFUSED/);
  assert.throws(() => validateInputs({ ...ok, FIELD: 'a b' }), /REFUSED/);
});
test('refuses GMP fields (OD-172)', () => {
  assert.throws(() => validateInputs({ ...ok, FIELD: 'gmpPrice' }), /GMP/);
});
test('refuses a window without Z, reversed, or over 7 days', () => {
  assert.throws(() => validateInputs({ ...ok, FROM_UTC: '2026-12-16T19:00:00+05:30' }), /UTC/);
  assert.throws(() => validateInputs({ ...ok, TO_UTC: ok.FROM_UTC }), /before/);
  assert.throws(() => validateInputs({ ...ok, TO_UTC: '2026-12-30T00:00:00Z' }), /7 days/);
});
