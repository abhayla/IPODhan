import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateOrganizationSchema } from '@/lib/seo/structured-data';

// Requirement 10.15 (D288, D291): no page and no search-engine data prints an ipodhan.com
// address, and nothing tells a reader to contact us, because nobody receives it.
const REPO = resolve(__dirname, '../../..');
const ROOTS = ['web/app', 'web/components', 'web/lib', 'web/public', 'packages/shared/src/seo'];

// No reader sees these: admin screens, alert mail, a test route and calendar event ids.
const INTERNAL = [
  'web/app/admin/',
  'web/app/api/admin/',
  'web/app/api/sentry-test/',
  'web/components/admin/',
  'web/lib/admin/',
  'web/lib/services/',
  'web/lib/calendar/ipo-ics.ts',
];

const ADDRESS = /[\w.+-]+(@|&#64;|%40)([\w-]+\.)*ipodhan\.com/i;
const PROMISE = /contact\s+(us|support|our\s+support)|support\s+team/i;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sources(path);
    return /\.(tsx?|jsx?|mjs|json|txt|xml|html|webmanifest)$/.test(name) ? [path] : [];
  });
}

const readerFiles = ROOTS.flatMap((root) => sources(join(REPO, root)))
  .map((path) => relative(REPO, path).replace(/\\/g, '/'))
  .filter((path) => !INTERNAL.some((prefix) => path.startsWith(prefix)));

function offenders(pattern: RegExp): string[] {
  return readerFiles.flatMap((path) =>
    readFileSync(join(REPO, path), 'utf8')
      .split('\n')
      .flatMap((line, i) => (pattern.test(line) ? [`${path}:${i + 1}`] : [])),
  );
}

describe('no contact that nobody receives', () => {
  it('scans the legal pages and the search-engine data', () => {
    expect(readerFiles).toEqual(
      expect.arrayContaining([
        'web/app/terms/page.tsx',
        'web/app/disclaimer/page.tsx',
        'web/app/privacy/page.tsx',
        'web/lib/seo/structured-data.ts',
      ]),
    );
  });

  it('prints no ipodhan.com email address', () => {
    expect(offenders(ADDRESS)).toEqual([]);
  });

  it('tells no reader to contact us', () => {
    expect(offenders(PROMISE)).toEqual([]);
  });

  it('gives search engines no contact point', () => {
    const data = JSON.stringify(generateOrganizationSchema());
    expect(data).not.toMatch(ADDRESS);
    expect(data).not.toContain('contactPoint');
  });
});
