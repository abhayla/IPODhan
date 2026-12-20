import test from 'node:test';
import assert from 'node:assert/strict';
import { countViolations, findOffenders } from '../ci/check-design-tokens.mjs';

test('counts raw hex colours and font-family literals, not tokens or anchors', () => {
  assert.equal(countViolations('<p className="text-foreground bg-card">'), 0);
  assert.equal(countViolations('<a href="#overview">'), 0);
  assert.equal(countViolations('const c = "#1f5fae";'), 1);
  assert.equal(countViolations('<p className="text-[#abc]">'), 1);
  assert.equal(countViolations(".style('font-family', 'var(--font-sans)')"), 0);
  assert.equal(countViolations("style={{ fontFamily: 'Arial, sans-serif' }}"), 1);
  assert.equal(countViolations("fill = '#fff';"), 1);
  assert.equal(countViolations('color: rgba(0,0,0,.5)'), 1);
  assert.equal(countViolations('// colour #1f5fae in a comment'), 0);
});

test('a file passes up to its baseline and fails above it or when new', () => {
  const text = { 'web/components/a.tsx': 'x = "#1f5fae"; y = "#dfe5ee";', 'web/components/b.tsx': 'z = "#1f5fae";' };
  const read = (f) => text[f];
  assert.deepEqual(findOffenders(['web/components/a.tsx'], read, { 'web/components/a.tsx': 2 }), []);
  assert.equal(findOffenders(['web/components/a.tsx'], read, { 'web/components/a.tsx': 1 }).length, 1);
  assert.equal(findOffenders(['web/components/b.tsx'], read, {}).length, 1);
  assert.deepEqual(findOffenders(['web/app/globals.css'], () => '#1f5fae', {}), []);
});
