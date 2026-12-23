/**
 * A40: phone readers could not read several status colours (production, 23 Dec 2026, 360 px):
 * green chip 4.37:1, teal avatar 2.42:1, calendar amber 3.09:1 and teal 3.55:1, grey "—" 2.66:1.
 * Guards the colour tokens in globals.css (and the registrar avatar palette) at WCAG AA 4.5:1.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { getColorFromName } from '@/lib/utils/registrar-utils';

const css = readFileSync(path.join(process.cwd(), 'app/globals.css'), 'utf8');
const tailwind = readFileSync(createRequire(import.meta.url).resolve('tailwindcss/theme.css'), 'utf8');

type Rgb = [number, number, number];
const gamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

function oklch(L: number, C: number, h: number): Rgb {
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((v) => gamma(Math.min(1, Math.max(0, v)))) as Rgb;
}

/** The colour a `text-<name>` or `bg-<name>` class paints: our override, else Tailwind's default. */
function colour(name: string, kind: 'text' | 'bg' = 'bg'): Rgb {
  if (name === 'white') return [1, 1, 1];
  const keys = kind === 'text' ? [`--text-color-${name}`, `--color-${name}`] : [`--color-${name}`];
  for (const key of keys) {
    const hex = css.match(new RegExp(`${key}:\\s*#([0-9a-fA-F]{6})`));
    if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16) / 255) as Rgb;
  }
  if (name === 'destructive') return oklch(0.58, 0.22, 27);
  const def = tailwind.match(new RegExp(`--color-${name}:\\s*oklch\\(([\\d.]+)% ([\\d.]+) ([\\d.]+)`));
  if (!def) throw new Error(`no colour for ${name}`);
  return oklch(Number(def[1]) / 100, Number(def[2]), Number(def[3]));
}

function ratio(a: Rgb, b: Rgb): number {
  const lum = (c: Rgb) => 0.2126 * linear(c[0]) + 0.7152 * linear(c[1]) + 0.0722 * linear(c[2]);
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// text class -> every background it is read on (white card, grey page, its own tint)
const PAGE = ['white', 'gray-50'];
const PAIRS: Array<[string, string[]]> = [
  ['gray-400', [...PAGE, 'gray-100']],
  ['green-600', [...PAGE, 'green-50']],
  ['green-700', [...PAGE, 'green-50', 'green-100']],
  ['emerald-600', [...PAGE, 'emerald-50']],
  ['teal-600', [...PAGE, 'yellow-50']],
  ['amber-600', [...PAGE, 'yellow-50', 'amber-50']],
  ['yellow-600', [...PAGE, 'yellow-50']],
  ['orange-600', [...PAGE, 'orange-50']],
  ['red-600', [...PAGE, 'red-50', 'red-100']],
];

describe('status colours contrast (WCAG AA 4.5:1)', () => {
  it.each(PAIRS)('text-%s is readable on each of its backgrounds', (text, backgrounds) => {
    for (const bg of backgrounds) {
      expect(ratio(colour(text, 'text'), colour(bg)), `${text} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('red error text is readable on white and on its own 10% pink tint', () => {
    const red = oklch(0.58, 0.22, 27); // --destructive, the tint behind the text
    for (const under of [colour('white'), colour('gray-50')]) {
      const tint = red.map((v, i) => v * 0.1 + under[i] * 0.9) as Rgb;
      for (const bg of [under, tint]) expect(ratio(colour('destructive', 'text'), bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('every registrar avatar colour carries white initials', () => {
    const classes = new Set(Array.from({ length: 26 }, (_, i) => getColorFromName(String.fromCharCode(65 + i))));
    expect(classes.size).toBe(8);
    for (const cls of classes) {
      expect(ratio(colour('white'), colour(cls.replace('bg-', ''))), cls).toBeGreaterThanOrEqual(4.5);
    }
  });

  // the admin login page is dark through a gradient and a half-opaque card, not a solid bg class
  it.each(['.bg-gray-700', '.bg-gray-800', '.bg-gray-900', '.bg-gray-800\\/50', '.from-gray-900'])(
    '%s keeps the light grey text it had',
    (selector) => {
      const block = css.match(/([^{}]*)\{\s*--text-color-gray-400:\s*#8a96aa;/);
      const selectors = block?.[1].replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((x) => x.trim());
      expect(selectors).toContain(selector);
    }
  );
});
