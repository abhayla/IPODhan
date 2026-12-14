import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { checkBudgets, routeGzipBytes } from '../ci/check-js-budget.mjs';

const big = randomBytes(40 * 1024);
const files = { 'a.js': big, 'b.js': Buffer.from('x'.repeat(1000)), 'c.css': Buffer.from('body{}') };
const read = (f) => files[f];
const pages = { '/p/page': ['a.js', 'b.js', 'a.js', 'c.css'], '/q/page': ['b.js'] };

test('counts each js file once, ignores css, uses gzip size', () => {
  const expected = gzipSync(files['a.js']).length + gzipSync(files['b.js']).length;
  assert.equal(routeGzipBytes(pages, '/p/page', read), expected);
});

test('flags a route over budget and reports a missing route', () => {
  const rows = checkBudgets({ routes: { '/p/page': 10, '/q/page': 10, '/nope/page': 10 } }, pages, read);
  const by = Object.fromEntries(rows.map((r) => [r.route, r]));
  assert.ok(by['/p/page'].kb > by['/p/page'].maxKb);
  assert.ok(by['/q/page'].kb <= by['/q/page'].maxKb);
  assert.equal(by['/nope/page'].kb, null);
});
