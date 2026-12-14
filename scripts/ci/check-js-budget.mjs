#!/usr/bin/env node
// Per-route client JavaScript budget (A41, 14 Dec 2026). Run after `next build`.
// Sums the gzipped size of every .js file a route's page loads (from
// .next/app-build-manifest.json) and fails when a route is over its budget in
// scripts/ci/js-budget.json. Two defects this stops from coming back: a namespace import of a
// whole library (lucide-react, about 370 KB gzipped) and an SDK shipped with no DSN (Sentry,
// 119 KB). To raise a budget, change the number in js-budget.json with the reason in the PR.
import { readFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export function routeGzipBytes(manifestPages, route, readFile) {
  const files = manifestPages[route];
  if (!files) return null;
  return [...new Set(files.filter((f) => f.endsWith('.js')))].reduce(
    (sum, f) => sum + gzipSync(readFile(f)).length,
    0,
  );
}

export function checkBudgets(budgets, manifestPages, readFile) {
  return Object.entries(budgets.routes).map(([route, maxKb]) => {
    const bytes = routeGzipBytes(manifestPages, route, readFile);
    return { route, maxKb, kb: bytes === null ? null : Math.round(bytes / 1024) };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  const nextDir = resolve(process.argv[2] || join(here, '../../web/.next'));
  const manifestPath = join(nextDir, 'app-build-manifest.json');
  if (!existsSync(manifestPath)) {
    console.error(`js-budget: ${manifestPath} not found. Run \`next build\` first.`);
    process.exit(2);
  }
  const pages = JSON.parse(readFileSync(manifestPath, 'utf8')).pages;
  const budgets = JSON.parse(readFileSync(join(here, 'js-budget.json'), 'utf8'));
  const rows = checkBudgets(budgets, pages, (f) => readFileSync(join(nextDir, f)));
  let failed = 0;
  for (const r of rows) {
    const status = r.kb === null ? 'MISSING' : r.kb > r.maxKb ? 'OVER' : 'ok';
    if (status !== 'ok') failed++;
    console.log(`js-budget ${status.padEnd(7)} ${r.route.padEnd(40)} ${r.kb ?? '-'} KB gzip (budget ${r.maxKb})`);
  }
  if (failed) {
    console.error(`js-budget: ${failed} route(s) over budget or missing. See scripts/ci/check-js-budget.mjs.`);
    process.exit(1);
  }
}
