import test from 'node:test';
import assert from 'node:assert/strict';
import { jsonLdHit } from '../lib/json-ld-in-html.mjs';

test('a parseable ld+json script passes', () => {
  assert.equal(jsonLdHit('<script type="application/ld+json">{"@type":"WebSite"}</script>'), null);
});
test('only the RSC payload mention (no script tag) fails', () => {
  assert.match(jsonLdHit('self.__next_f.push([1,"ld+json dangerouslySetInnerHTML"])'), /no <script/);
});
test('invalid JSON fails', () => {
  assert.match(jsonLdHit('<script type="application/ld+json">{oops</script>'), /does not parse/);
});
