import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstHtmlPendingHit, FIRST_HTML_ROUTES } from '../lib/first-html-boundaries.mjs';

test('a pending boundary in the first HTML is a hit and is counted', () => {
  const html = '<div>x</div><!--$?--><template id="B:0"></template><div class="sk"></div><!--/$-->' +
    '<!--$?--><template id="B:1"></template><!--/$-->';
  assert.match(firstHtmlPendingHit(html), /^2 pending Suspense boundaries/);
  assert.match(firstHtmlPendingHit('<!--$?--><template id="B:0"></template>'), /^1 pending Suspense boundary /);
});

test('a bare Loading placeholder is a hit', () => {
  assert.match(firstHtmlPendingHit('<main><div>Loading...</div></main>'), /Loading/);
});

test('resolved boundaries, real tables and empty input pass', () => {
  assert.equal(firstHtmlPendingHit('<!--$--><table><tbody><tr><td>Acme</td></tr></tbody></table><!--/$-->'), null);
  assert.equal(firstHtmlPendingHit(''), null);
  assert.equal(firstHtmlPendingHit(undefined), null);
});

test('route list covers the list pages and has no duplicates', () => {
  assert.equal(new Set(FIRST_HTML_ROUTES).size, FIRST_HTML_ROUTES.length);
  for (const r of ['/', '/mainboard-ipo-listings', '/ncd', '/history', '/tools/compare']) {
    assert.ok(FIRST_HTML_ROUTES.includes(r), r);
  }
});
