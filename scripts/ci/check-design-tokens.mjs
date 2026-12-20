#!/usr/bin/env node
/**
 * Design-system guard (docs/design-system.md). Colours and fonts are defined once, in
 * web/app/globals.css (@theme / :root) and web/app/layout.tsx. A component that carries its own raw
 * hex colour or font-family can drift from the approved look, so each file may hold no more of them
 * than its entry in design-tokens-baseline.json (the exceptions that existed when the guard landed:
 * chart libraries that need literal colours). A new file, or a file above its count, fails.
 * Lower a count in the baseline when you remove an exception.
 *
 * Exit 1 names every offending file with its count.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
export const ROOTS = ['web/app', 'web/components'];
// The theme itself, and the error page that replaces the root layout and so cannot reach its fonts.
export const EXEMPT_FILES = new Set(['web/app/globals.css', 'web/app/layout.tsx', 'web/app/global-error.tsx']);
const SKIP_DIRS = new Set(['node_modules', '.next', 'tests', '__tests__', '__mocks__']);
const EXT = /\.(ts|tsx|css)$/;
const TEST_FILE = /\.(test|spec|stories)\.[a-z]+$/;
// 6 or 8 digit hex, a quoted or bracketed 3 digit hex, or an rgb()/hsl()/oklch() colour function.
const HEX = /(?<![&\w/])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6})\b|\[#[0-9a-fA-F]{3}\]|['"`]#[0-9a-fA-F]{3}['"`]|\b(?:rgba?|hsla?|oklch|oklab)\(/g;
// A font-family that is not one of the two theme variables.
const FONT = /(?:font-family|fontFamily)['"]?\s*[:,]\s*['"`](?!var\(--font-(?:sans|mono)\))/g;

export function countViolations(text) {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  return (code.match(HEX) || []).length + (code.match(FONT) || []).length;
}

export function findOffenders(files, readText, baseline) {
  const offenders = [];
  for (const file of files) {
    if (EXEMPT_FILES.has(file) || TEST_FILE.test(file)) continue;
    const n = countViolations(readText(file));
    const allowed = baseline[file] ?? 0;
    if (n > allowed) offenders.push(`${file}: ${n} raw colour/font-family literal(s), baseline allows ${allowed}`);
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
  const read = (f) => readFileSync(join(REPO, f), 'utf8');
  const files = listFiles();
  if (process.argv.includes('--write-baseline')) {
    const b = {};
    for (const f of files) {
      if (EXEMPT_FILES.has(f) || TEST_FILE.test(f)) continue;
      const n = countViolations(read(f));
      if (n) b[f] = n;
    }
    process.stdout.write(JSON.stringify(b, null, 2) + '\n');
    process.exit(0);
  }
  const baseline = JSON.parse(read('scripts/ci/design-tokens-baseline.json'));
  const offenders = findOffenders(files, read, baseline);
  if (offenders.length) {
    console.error(`check-design-tokens: FAIL ${offenders.length} file(s) add raw colours or fonts outside the theme.`);
    console.error('  Use a token (text-foreground, bg-card, text-primary, .ds-card ...) from web/app/globals.css; see docs/design-system.md.');
    for (const o of offenders) console.error(`  ${o}`);
    process.exit(1);
  }
  console.log('check-design-tokens: OK, no new raw colour or font-family outside the theme');
}
