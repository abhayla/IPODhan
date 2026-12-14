/**
 * A37: list pages must ship their content in the first HTML, not a skeleton.
 *
 * Measured 2026-12-14 on a production build (`next build` + `next start`, 20 seeded rows):
 * a `loading.tsx` or a `<Suspense>` around server-fetched content made the server send the
 * fallback first and the real table later inside a hidden chunk (pending boundaries: `/` 1,
 * listings 4, calendars 3, trackers 1, rights/ofs/ncd 1). With both removed: 0 on all of them.
 * Live detection: audit-prod.mjs "server-renders real data (not chrome-only)".
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const appDir = path.join(process.cwd(), 'app');

const LIST_PAGES = [
  'page.tsx',
  'mainboard-ipo-listings/page.tsx',
  'sme-ipo-listings/page.tsx',
  'fpo-listings/page.tsx',
  'mainboard-ipo-calendar/page.tsx',
  'sme-ipo-calendar/page.tsx',
  'mainboard-ipo-performance-tracker/page.tsx',
  'sme-ipo-performance-tracker/page.tsx',
  'rights-issues/page.tsx',
  'ofs/page.tsx',
  'ncd/page.tsx',
  'history/page.tsx',
  'mainboard-ipos/page.tsx',
  'sme-ipos/page.tsx',
  'dashboard/page.tsx',
];

function stripComments(source: string): string {
  return source.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

function publicRouteDirs(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'admin' || entry.name === 'api') continue;
    const sub = path.join(dir, entry.name);
    found.push(sub);
    publicRouteDirs(sub, found);
  }
  return found;
}

describe('list pages first HTML (A37)', () => {
  it.each(LIST_PAGES)('%s does not put its content behind a Suspense boundary', (file) => {
    const code = stripComments(readFileSync(path.join(appDir, file), 'utf8'));
    expect(code).not.toMatch(/<Suspense\b/);
  });

  it('no public route has a loading.tsx (it wraps the page in a boundary)', () => {
    const offenders = [appDir, ...publicRouteDirs(appDir)]
      .filter((dir) => existsSync(path.join(dir, 'loading.tsx')))
      .map((dir) => path.relative(appDir, dir) || '.');
    expect(offenders).toEqual([]);
  });

  it('AsyncErrorBoundary adds no Suspense boundary', () => {
    const code = stripComments(
      readFileSync(path.join(process.cwd(), 'components/error/AsyncErrorBoundary.tsx'), 'utf8'),
    );
    expect(code).not.toMatch(/Suspense/);
  });
});
