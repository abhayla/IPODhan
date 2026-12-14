// A25b: the held-proof invariant for the face-value-as-band repair counts exactly the rows its SQL returns and
// selects with the same predicate as the repair tool and the floor check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import faceValueBandInvariant, { FACE_VALUE_BAND_SQL } from '../lib/repair-invariants/face-value-band.mjs';

test('the invariant counts one violation per returned row and names it', async () => {
  const seen = [];
  const pool = { query: async (sql) => { seen.push(sql); return { rows: [{ slug: 'stanbik-agro-ltd', status: 'LISTED', priceMin: 1000, faceValue: 1000 }] }; } };
  const { count, details } = await faceValueBandInvariant(pool);
  assert.equal(count, 1);
  assert.deepEqual(details, [{ slug: 'stanbik-agro-ltd', status: 'LISTED', priceMin: 1000, faceValue: 1000 }]);
  assert.equal(seen[0], FACE_VALUE_BAND_SQL);
});

test('a clean database reads zero', async () => {
  const { count, details } = await faceValueBandInvariant({ query: async () => ({ rows: [] }) });
  assert.equal(count, 0);
  assert.deepEqual(details, []);
});

test('the predicate is floor = cap = face value on visible IPO rows, like the repair tool and the floor check', () => {
  assert.match(FACE_VALUE_BAND_SQL, /price_range_min = i\.price_range_max AND i\.price_range_min = i\.face_value/);
  assert.match(FACE_VALUE_BAND_SQL, /offering_type = 'IPO'/);
  assert.match(FACE_VALUE_BAND_SQL, /hidden_at IS NULL/);
});
