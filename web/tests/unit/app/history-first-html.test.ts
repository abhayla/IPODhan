/**
 * A30: /history must not wrap its table in a Suspense boundary.
 *
 * Measured 2026-12-14 on a production build (`next build` + `next start`): with the
 * wrapper the first HTML carried `<template id="B:0">` + `<div>Loading...</div>` and the
 * table arrived hidden until scripts ran; without it the table is in the first HTML.
 * The live check is audit-prod.mjs "/history server-renders real data (not chrome-only)".
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

describe('/history first HTML (A30)', () => {
  const source = readFileSync(path.join(process.cwd(), 'app/history/page.tsx'), 'utf8');
  const code = source.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

  it('does not put the page content behind a Suspense boundary', () => {
    expect(code).not.toMatch(/<Suspense\b/);
  });
});
