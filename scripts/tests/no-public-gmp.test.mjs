import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noPublicGmpHit } from '../lib/no-public-gmp.mjs';

test('finds GMP in page text, JSON keys and grey-market wording', () => {
  assert.match(noPublicGmpHit('<td>GMP</td><td>₹42</td>'), /GMP/);
  assert.match(noPublicGmpHit('{"slug":"x","gmpPrice":42}'), /gmpPrice/);
  assert.match(noPublicGmpHit('the grey market premium is'), /grey market/);
  assert.match(noPublicGmpHit('Grey-Market'), /Grey-Market/);
});

test('clean bodies and words merely containing the letters pass', () => {
  assert.equal(noPublicGmpHit('<h1>Subscription 12.4x</h1>'), null);
  assert.equal(noPublicGmpHit('{"subscriptionTotal":3.1,"slug":"abgmpx"}'), null);
  assert.equal(noPublicGmpHit(''), null);
});
