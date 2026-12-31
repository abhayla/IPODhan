import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// 14.10: going back to an earlier version rebuilds it, so a build must not call another site for a font.
const WEB = resolve(__dirname, '../../..');
const SOURCE_DIRS = ['app', 'components', 'lib'];
const GOOGLE_FONT = /next\/font\/google|fonts\.googleapis\.com|fonts\.gstatic\.com/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(tsx?|jsx?|mjs|css)$/.test(name) ? [path] : [];
  });
}

describe('the web build takes no font from Google', () => {
  it('no source file loads a font from Google', () => {
    const offenders = SOURCE_DIRS.flatMap((d) => sources(join(WEB, d)))
      .filter((file) => GOOGLE_FONT.test(readFileSync(file, 'utf8')))
      .map((file) => relative(WEB, file));
    expect(offenders).toEqual([]);
  });

  it('every font file the layout names is in the repo with its licence', () => {
    const layout = join(WEB, 'app/layout.tsx');
    const named = readFileSync(layout, 'utf8').match(/\.\/fonts\/[\w./-]+\.woff2/g) ?? [];
    expect(named.length).toBeGreaterThan(0);
    for (const file of named) {
      const path = join(dirname(layout), file);
      expect(existsSync(path), file).toBe(true);
      expect(readFileSync(path).subarray(0, 4).toString('latin1'), file).toBe('wOF2');
      expect(existsSync(join(dirname(path), 'OFL.txt')), `licence beside ${file}`).toBe(true);
    }
  });
});
