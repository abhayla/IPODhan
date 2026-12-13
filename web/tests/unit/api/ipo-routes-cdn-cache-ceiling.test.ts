/**
 * A corrected value must reach readers within minutes. The server cache is invalidated on every
 * write, but a response header that lets the CDN or the browser keep an answer for a day (or a week)
 * puts the old value out of reach of that invalidation. Found 2026-12-13: /api/ipos/history sent
 * `public, max-age=86400` and staging served 370 rows at limit=20 while limit=19 and 21 said 371.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../../app/api/ipos');
const CEILING_SECONDS = 1800;

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return routeFiles(full);
    return name === 'route.ts' ? [full] : [];
  });
}

describe('IPO API routes: shared-cache lifetime ceiling', () => {
  const files = routeFiles(ROOT);

  it('finds the route files', () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it(`no IPO route lets a CDN or browser keep an answer longer than ${CEILING_SECONDS}s`, () => {
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      for (const line of text.split('\n')) {
        if (!/Cache-Control/.test(line)) continue;
        for (const m of line.matchAll(/\b(s-maxage|max-age)=(\d+)/g)) {
          if (Number(m[2]) > CEILING_SECONDS) {
            offenders.push(`${path.relative(ROOT, file)}: ${m[1]}=${m[2]}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
