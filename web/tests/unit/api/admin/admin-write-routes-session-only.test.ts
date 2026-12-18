/**
 * Class guard: every mutating handler (POST/PUT/PATCH/DELETE) under app/api/admin is wrapped in
 * withAdminSessionAuth (machine token -> 403), unless it is on the reviewed list below.
 * Machine writers: status/update and revalidate (scraper, via requireAdminAuth). login has no auth by design.
 * overrides and rank-rules check authMethod inline (own tests).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../../../app/api/admin');
const EXEMPT: Record<string, string> = {
  'status/update/route.ts': 'machine caller: scraper/src/index.ts status step',
  'revalidate/route.ts': 'machine caller: scraper page-revalidation-trigger',
  'auth/login/route.ts': 'pre-auth by design',
  'overrides/route.ts': 'inline authMethod check, admin-overrides-route.test.ts',
  'rank-rules/route.ts': 'inline authMethod check, admin-rank-rules-route.test.ts',
};

function routes(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? routes(path.join(dir, e.name)) : e.name === 'route.ts' ? [path.join(dir, e.name)] : [],
  );
}

describe('admin write routes are session-only', () => {
  const files = routes(ROOT);
  it('finds the routes', () => expect(files.length).toBeGreaterThan(30));

  for (const f of files) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    const src = fs.readFileSync(f, 'utf8');
    const writes = [...src.matchAll(/export (?:const|async function|function) (POST|PUT|PATCH|DELETE)\b([^\n]*)/g)];
    if (!writes.length) continue;
    it(rel, () => {
      if (EXEMPT[rel]) return;
      for (const [, method, rest] of writes) {
        expect(rest, `${rel} ${method}`).toMatch(/withAdminSessionAuth\(/);
      }
    });
  }
});
