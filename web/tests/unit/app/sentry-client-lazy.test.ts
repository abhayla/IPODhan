import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// A static import pulls the whole Sentry browser SDK (about 120 KB gzipped) into every
// page's JavaScript, even where no DSN is set and Sentry never starts (A41, 14 Dec 2026).
const files = ['instrumentation-client.ts', 'app/global-error.tsx'];

describe('Sentry browser SDK is loaded on demand', () => {
  for (const file of files) {
    it(`${file} has no static @sentry/nextjs import`, () => {
      const source = readFileSync(resolve(__dirname, '../../../', file), 'utf8');
      expect(source).not.toMatch(/^import\s[^;]*from\s+['"]@sentry\/nextjs['"]/m);
      expect(source).toMatch(/import\(['"]@sentry\/nextjs['"]\)/);
    });
  }
});
