import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findOffenders, ALLOWED_FILES } from '../ci/check-no-public-gmp.mjs';

const read = (map) => (f) => map[f];

test('a GMP identifier, label or SEO keyword in public code is refused, with file:line', () => {
  const files = {
    'web/components/ipo/Card.tsx': 'const a = 1;\n<span>GMP: {ipo.gmp}</span>\n',
    'web/lib/seo/metadata.ts': "keywords: ['IPO GMP'],",
    'web/lib/services/score.ts': 'weight.gmpPremium = 0.2;',
    'web/app/x/page.tsx': '<p>Grey market premium</p>',
    'web/app/y/page.tsx': '<p>grey-market</p>',
  };
  const out = findOffenders(Object.keys(files), read(files));
  assert.equal(out.length, 5);
  assert.equal(out[0], 'web/components/ipo/Card.tsx:2: <span>GMP: {ipo.gmp}</span>');
});

test('comments, the data layer, tests and the explainer page pass', () => {
  const files = {
    'web/lib/a.ts': '// GMP retired (OD-172)\n/* gmp\n still a comment */ const ok = 1;\nconst url = "https://x"; // gmp note\n',
    'web/components/b.tsx': '<div>{/* GMP removed */}</div>',
    'web/lib/db/index.ts': 'export { gmpRecords } from "@ipodhan/shared/db/schema";',
    'web/components/c.test.tsx': 'expect(x).not.toContain("GMP")',
    [[...ALLOWED_FILES][0]]: '<h1>Why IPODhan shows no GMP</h1>',
  };
  assert.deepEqual(findOffenders(Object.keys(files), read(files)), []);
});

test('only the named files are allowed: a sibling repair script is still refused', () => {
  assert.ok(ALLOWED_FILES.has('web/lib/scripts/calculate-ratings.ts'));
  const files = {
    'web/lib/scripts/calculate-ratings.ts': 'const GMP_RATIONALE_PATTERN = /gmp/i;',
    'web/lib/scripts/other.ts': 'const gmp = 1;',
  };
  assert.deepEqual(findOffenders(Object.keys(files), read(files)), ['web/lib/scripts/other.ts:1: const gmp = 1;']);
});

test('code after a closed block comment on the same line is still checked', () => {
  const files = { 'web/lib/c.ts': '/* note */ const gmp = 1;' };
  assert.equal(findOffenders(Object.keys(files), read(files)).length, 1);
});

test('the explainer route literal may be registered elsewhere, but nothing more around it', () => {
  const ok = { 'web/lib/services/targets.ts': "  '/ipo-gmp': 'static explainer (OD-172)'," };
  assert.deepEqual(findOffenders(Object.keys(ok), read(ok)), []);
  const bad = {
    'web/lib/a.ts': "const href = '/ipo-gmp/live';",
    'web/lib/b.ts': "const t = '/ipo-gmp' + ipo.gmp;",
  };
  assert.equal(findOffenders(Object.keys(bad), read(bad)).length, 2);
});
