import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// A43/A45: JSON-LD in a raw <script> must go through toJsonLdScript (it escapes "<"), because company
// names come from scrapers and admin edits. A bare JSON.stringify can let a value close the tag.
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.tsx')) out.push(p);
  }
  return out;
}

describe('JSON-LD script bodies are escaped', () => {
  it('no ld+json script uses a bare JSON.stringify', () => {
    const root = join(__dirname, '..', '..', '..');
    const files = [...walk(join(root, 'app')), ...walk(join(root, 'components'))];
    const offenders = files.filter((f) => {
      const src = readFileSync(f, 'utf8');
      return src.split('application/ld+json').slice(1).some((after) => /^[\s\S]{0,300}__html:\s*JSON\.stringify\(/.test(after));
    });
    expect(offenders).toEqual([]);
  });
});
