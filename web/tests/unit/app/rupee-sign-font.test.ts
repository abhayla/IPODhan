import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// A47: Inter's 83 KB latin-ext file is the only Inter file holding the rupee sign. The page font stacks
// must take U+20B9 from a local font first so prices do not trigger that download.
describe('rupee sign font stack', () => {
  const css = readFileSync(join(__dirname, '..', '..', '..', 'app', 'globals.css'), 'utf8');

  it('declares local Rupee Sign faces for regular and bold, limited to U+20B9', () => {
    const faces = css.match(/@font-face\s*\{[^}]*"Rupee Sign"[^}]*\}/g) || [];
    expect(faces.length).toBe(2);
    for (const f of faces) {
      expect(f).toContain('unicode-range: U+20B9');
      expect(f).toContain('local(');
      expect(f).not.toContain('url(');
    }
  });

  it('puts Rupee Sign first in .font-sans and .font-mono', () => {
    expect(css).toMatch(/\.font-sans\s*\{\s*font-family:\s*"Rupee Sign",\s*var\(--font-sans\)/);
    expect(css).toMatch(/\.font-mono\s*\{\s*font-family:\s*"Rupee Sign",\s*var\(--font-mono\)/);
  });
});
