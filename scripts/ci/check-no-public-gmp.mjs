#!/usr/bin/env node
/**
 * OD-172 detection: IPODhan publishes no grey market premium (SEBI PR No. 76/2026, F-247).
 * Any GMP reference left in the code that builds public pages, public API responses, SEO
 * metadata or the admin is a regression: a figure, a GMP-derived score input or a "GMP" title
 * reaching a reader. The data layer (web/lib/db, the schema) is exempt because the stored rows
 * are kept, unread (OD-172). The one explainer page that says why the site shows no GMP is the
 * only allowed mention. Comment lines are ignored so a retirement note can cite OD-172.
 *
 * Exit 1 names every offending file:line.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

export const ROOTS = ['web/app', 'web/components', 'web/lib', 'web/hooks', 'web/middleware.ts'];
export const EXEMPT_DIRS = ['web/lib/db/'];
// The explainer page, and the offline repair command that finds stored ratings still citing
// GMP so they can be recomputed without it (calculate-ratings --gmp-repair). Neither serves a
// figure; each is named here, never a whole directory.
export const ALLOWED_FILES = new Set(['web/app/ipo-gmp/page.tsx', 'web/lib/scripts/calculate-ratings.ts']);
const SKIP_DIRS = new Set(['node_modules', '.next', 'tests', '__tests__', '__mocks__']);
const EXT = /\.(ts|tsx|mts|js|mjs|jsx)$/;
const TEST_FILE = /\.(test|spec|stories)\.[a-z]+$/;
export const GMP = /gmp|grey[\s_-]?market/i;
// The explainer's own route path may be named where routes are registered (revalidation
// targets, link lists); the quoted literal carries no figure.
export const EXPLAINER_ROUTE_LITERAL = /(['"`])\/ipo-gmp\1/g;

export function findOffenders(files, readText) {
  const offenders = [];
  for (const file of files) {
    if (ALLOWED_FILES.has(file) || TEST_FILE.test(file)) continue;
    if (EXEMPT_DIRS.some((d) => file.startsWith(d))) continue;
    let inBlock = false;
    readText(file).split(/\r?\n/).forEach((line, i) => {
      let code = line;
      if (inBlock) {
        const end = code.indexOf('*/');
        if (end === -1) return;
        code = code.slice(end + 2);
        inBlock = false;
      }
      code = code.replace(/\/\*.*?\*\//g, '').replace(/\{\s*\/\*.*?\*\/\s*\}/g, '');
      const open = code.indexOf('/*');
      if (open !== -1) {
        inBlock = true;
        code = code.slice(0, open);
      }
      code = code.replace(/(^|[^:])\/\/.*$/, '$1').replace(EXPLAINER_ROUTE_LITERAL, '');
      if (GMP.test(code)) offenders.push(`${file}:${i + 1}: ${line.trim()}`);
    });
  }
  return offenders;
}

function walk(path, out) {
  const st = statSync(path, { throwIfNoEntry: false });
  if (!st) return;
  if (st.isFile()) {
    if (EXT.test(path)) out.push(relative(REPO, path).split(sep).join('/'));
    return;
  }
  for (const name of readdirSync(path)) {
    if (SKIP_DIRS.has(name) || name.startsWith('.')) continue;
    walk(join(path, name), out);
  }
}

export function listFiles() {
  const out = [];
  for (const root of ROOTS) walk(join(REPO, root), out);
  return out.sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const offenders = findOffenders(listFiles(), (f) => readFileSync(join(REPO, f), 'utf8'));
  if (offenders.length) {
    console.error(`check-no-public-gmp: FAIL ${offenders.length} GMP reference(s) in public/admin web code (OD-172, SEBI PR 76/2026):`);
    for (const o of offenders) console.error(`  ${o}`);
    process.exit(1);
  }
  console.log('check-no-public-gmp: OK, no GMP in web/app, web/components, web/lib (outside lib/db) or middleware');
}
