import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countForeignLines } from '../lib/repair-invariants/document-of-another-ipo.mjs';

test('(repair invariant) counts FOREIGN lines only, never SHARED or indented detail', () => {
  const out = ['repair-foreign-documents — DRY-RUN', 'SHARED   a PRICE_BAND_AD x verdict UNDECIDED: no page text', 'FOREIGN  b <- PRICE_BAND_AD y', '  cleared: nothing', 'FOREIGN  c <- RHP z', '2 found, 0 failed'].join('\n');
  assert.deepEqual(countForeignLines(out).length, 2);
  assert.equal(countForeignLines('SHARED only').length, 0);
});
