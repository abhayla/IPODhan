/**
 * Lighthouse (mobile, 2026-12-14, production, A40): Tailwind's default green-600 (3.2:1), orange-600 (3.6:1),
 * red-600 (4.1:1 on its pink tint) and white-on-cyan-500 (2.4:1) failed WCAG AA. globals.css remaps them once.
 * Guards the remap: each colour must reach 4.5:1 against white (red also against the red-50 tint).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const css = readFileSync(path.join(process.cwd(), 'app/globals.css'), 'utf8');

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}
function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
function token(name: string): string {
  const m = css.match(new RegExp(`^\\s*--color-${name}:\\s*(#[0-9a-fA-F]{6})`, 'm'));
  expect(m, `--color-${name} override missing in globals.css`).not.toBeNull();
  return m![1];
}

describe('status colours meet WCAG AA (A40)', () => {
  it.each(['green-600', 'orange-600', 'red-600', 'cyan-500'])('%s is at least 4.5:1 on white', (name) => {
    expect(ratio(token(name), '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });

  it('red-600 text is at least 4.5:1 on the red-50 tint used for badges', () => {
    expect(ratio(token('red-600'), '#fef2f2')).toBeGreaterThanOrEqual(4.5);
  });
});
