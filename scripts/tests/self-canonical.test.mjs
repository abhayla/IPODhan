import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalHit } from '../lib/self-canonical.mjs';

const tag = (href) => `<head><link rel="canonical" href="${href}"/></head>`;

test('a page naming itself passes, with or without trailing slash and host form', () => {
  assert.equal(canonicalHit(tag('https://ipodhan.com/history'), '/history'), null);
  assert.equal(canonicalHit(tag('https://ipodhan.com/history/'), '/history'), null);
  assert.equal(canonicalHit(tag('https://ipodhan.com'), '/'), null);
  assert.equal(canonicalHit(tag('https://ipodhan.com/'), '/'), null);
});

test('the home page canonical on another route is flagged (the A42 defect)', () => {
  assert.match(canonicalHit(tag('https://ipodhan.com'), '/mainboard-ipo-listings'), /not this page/);
});

test('a missing canonical or href is flagged', () => {
  assert.equal(canonicalHit('<head></head>', '/x'), 'no canonical link');
  assert.equal(canonicalHit('<link rel="canonical"/>', '/x'), 'canonical link has no href');
});
