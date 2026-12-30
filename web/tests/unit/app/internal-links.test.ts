/**
 * Requirement 10.15: every internal link in the menu, the footer, the About page
 * and the two "not found" pages has a page behind it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import nextConfig from '../../../next.config';

const WEB = path.resolve(__dirname, '../../..');

const LINK_SOURCES = [
  'components/layout/HeaderNew.tsx',
  'components/layout/MobileMenu.tsx',
  'components/layout/Footer.tsx',
  'app/about/page.tsx',
  'app/ipos/[slug]/not-found.tsx',
  'app/not-found.tsx',
];

function routePatterns(dir: string, segments: string[] = []): RegExp[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      const isGroup = entry.name.startsWith('(');
      return routePatterns(path.join(dir, entry.name), isGroup ? segments : [...segments, entry.name]);
    }
    if (entry.name !== 'page.tsx') return [];
    const source = segments.map((s) => (s.startsWith('[') ? '[^/]+' : s)).join('/');
    return [new RegExp(`^/${source}$`)];
  });
}

/** Literal `href="/x"`, `href='/x'` and `href: '/x'`; query and anchor dropped. */
function internalLinks(file: string): string[] {
  const text = readFileSync(path.join(WEB, file), 'utf8');
  return [...text.matchAll(/href\s*[=:]\s*\{?\s*["'`](\/[^"'`]*)["'`]/g)].map(
    (m) => m[1].split(/[?#]/)[0] || '/'
  );
}

describe('internal links lead to a page', () => {
  const pages = routePatterns(path.join(WEB, 'app'));

  it.each(LINK_SOURCES)('%s', async (file) => {
    const redirected = ((await nextConfig.redirects?.()) ?? []).map((r) => r.source);
    const links = internalLinks(file);
    expect(links.length).toBeGreaterThan(0);
    expect(
      links.filter((l) => !redirected.includes(l) && !pages.some((p) => p.test(l)))
    ).toEqual([]);
  });
});
