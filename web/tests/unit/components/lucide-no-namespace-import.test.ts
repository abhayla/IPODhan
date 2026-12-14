import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// `import * as X from 'lucide-react'` makes the bundler include every icon (A41, 14 Dec 2026:
// about 370 KB gzipped in the chunk every page loads). Name the icons you use instead.
const root = resolve(__dirname, '../../..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === 'node_modules' || name === '.next' || name === 'tests') return [];
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

describe('lucide-react is imported by name', () => {
  it('no source file uses a namespace import', () => {
    const offenders = ['app', 'components', 'lib', 'hooks', 'providers']
      .flatMap((d) => sourceFiles(join(root, d)))
      .filter((f) => /import\s+\*\s+as\s+\w+\s+from\s+['"]lucide-react['"]/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
