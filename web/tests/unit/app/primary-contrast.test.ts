/**
 * Lighthouse (mobile, 2026-12-14, production): every page failed color-contrast on the brand blue
 * (#407EC6 = 4.2:1 on white, text links and white-on-blue buttons need 4.5:1 for WCAG AA).
 * Guards --primary and --accent in globals.css against drifting back below AA.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

function oklchToLinearRgb(L: number, C: number, hDeg: number): [number, number, number] {
  const a = C * Math.cos((hDeg * Math.PI) / 180);
  const b = C * Math.sin((hDeg * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function contrastOnWhite(L: number, C: number, h: number): number {
  const [r, g, b] = oklchToLinearRgb(L, C, h).map((v) => Math.min(1, Math.max(0, v)));
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (luminance + 0.05);
}

function hexContrastOnWhite(hex: string): number {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

describe('brand colours contrast (WCAG AA)', () => {
  const css = readFileSync(path.join(process.cwd(), 'app/globals.css'), 'utf8');

  // The design system (docs/design-system.md) defines these as hex; every text colour on white must pass AA.
  it.each(['--primary', '--accent', '--muted-foreground', '--success-text', '--ok'])(
    '%s is at least 4.5:1 against white',
    (token) => {
      const hex = css.match(new RegExp(`^\\s*${token}:\\s*(#[0-9a-fA-F]{6})`, 'm'));
      if (hex) return expect(hexContrastOnWhite(hex[1])).toBeGreaterThanOrEqual(4.5);
      const match = css.match(new RegExp(`^\\s*${token}:\\s*oklch\\(([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)\\)`, 'm'));
      expect(match, `${token} not found`).not.toBeNull();
      const [L, C, h] = match!.slice(1).map(Number);
      expect(contrastOnWhite(L, C, h)).toBeGreaterThanOrEqual(4.5);
    }
  );
});
