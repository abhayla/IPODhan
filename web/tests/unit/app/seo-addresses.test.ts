/**
 * Every own-site address that search engines read (structured data, canonical
 * links, sitemap) has a page, a route handler or a public file behind it.
 * The sources are scanned as text, so a new page of any kind is covered.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import nextConfig from '../../../next.config';

const WEB = path.resolve(__dirname, '../../..');
const SHARED_SEO = path.resolve(WEB, '../packages/shared/src/seo');
const DYNAMIC = '*';

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'api' ? [] : files(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

function routes(dir: string, segments: string[] = []): string[][] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      const isGroup = entry.name.startsWith('(');
      return routes(path.join(dir, entry.name), isGroup ? segments : [...segments, entry.name]);
    }
    if (entry.name !== 'page.tsx' && entry.name !== 'route.ts') return [];
    return [segments.map((s) => (s.startsWith('[') ? DYNAMIC : s))];
  });
}

/** `${BASE_URL}/x`, `https://ipodhan.com/x`, `canonical: '/x'` and sitemap route keys. */
const ADDRESS_FORMS = [
  /(?:\$\{(?:BASE_URL|baseUrl)\}|https:\/\/ipodhan\.com)(\/[^'"`\s]*)/g,
  /canonical:\s*['"](\/[^'"]*)['"]/g,
];
const SITEMAP_KEY = /^\s*'(\/[^']*)':\s*\{/gm;

function addresses(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const forms = file.endsWith('sitemap.ts') ? [...ADDRESS_FORMS, SITEMAP_KEY] : ADDRESS_FORMS;
  return forms.flatMap((form) =>
    [...text.matchAll(form)].map((m) => m[1].replace(/\$\{[^}]*\}/g, DYNAMIC).split(/[?#]/)[0])
  );
}

describe('addresses given to search engines lead somewhere', () => {
  const known = routes(path.join(WEB, 'app'));
  const sources = [
    ...['app', 'components', 'lib/seo'].flatMap((d) => files(path.join(WEB, d))),
    ...files(SHARED_SEO),
  ];

  const resolves = (address: string, redirected: string[]) => {
    const parts = address.split('/').filter(Boolean);
    const publicFile = path.join(WEB, 'public', ...parts);
    return (
      redirected.includes(address) ||
      (existsSync(publicFile) && statSync(publicFile).isFile()) ||
      known.some(
        (route) =>
          route.length === parts.length &&
          route.every((s, i) => s === DYNAMIC || parts[i] === DYNAMIC || s === parts[i])
      )
    );
  };

  it('has no structured data, canonical or sitemap address without a page', async () => {
    const redirected = ((await nextConfig.redirects?.()) ?? []).map((r) => r.source);
    const found = sources.flatMap((file) =>
      addresses(file).map((address) => ({ file: path.relative(WEB, file), address }))
    );
    // Guards against the scan silently matching nothing.
    expect(found.map((f) => f.address)).toEqual(
      expect.arrayContaining(['/dashboard', `/ipos/${DYNAMIC}`, '/og-image.jpg', '/guides'])
    );
    expect(
      found
        .filter((f) => !resolves(f.address, redirected))
        .map((f) => `${f.file}: ${f.address}`)
    ).toEqual([]);
  });
});
