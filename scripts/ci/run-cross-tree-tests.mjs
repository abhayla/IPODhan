#!/usr/bin/env node
// Row E-checks-by-area: when one tree's unit suite is skipped, its tests that read the OTHER tree, or a file
// under docs/, still run.
// They are found by content on every run, so there is no list to keep up to date.
//   scraper — scraper unit tests that name web/ or docs/ (run when the scraper suite is skipped)
//   web     — website unit tests that name scraper/ or docs/ (run when the website suite is skipped)
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SUITES = {
  scraper: { root: 'scraper', dir: 'tests/unit', reads: /['"`/](web|docs)['"`/]/, args: ['--config', 'vitest.config.ts'] },
  web: { root: 'web', dir: 'tests/unit', reads: /(scraper|docs)['"`/]/, args: [] },
};

export function crossTreeTests(name, repo = process.cwd()) {
  const { root, dir, reads } = SUITES[name];
  const base = join(repo, root);
  return readdirSync(join(base, dir), { recursive: true })
    .map((p) => `${dir}/${String(p).replace(/\\/g, '/')}`)
    .filter((p) => /\.test\.tsx?$/.test(p) && reads.test(readFileSync(join(base, p), 'utf8')))
    .sort();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const name = process.argv[2];
  if (!SUITES[name]) throw new Error('usage: run-cross-tree-tests.mjs scraper|web');
  const files = crossTreeTests(name);
  // Finding none means the pattern broke, not that there is nothing to run.
  if (!files.length) throw new Error(`no ${name} test reads the other tree`);
  console.log(`${files.length} ${name} test files read the other tree`);
  const r = spawnSync('npx', ['vitest', 'run', ...SUITES[name].args, ...files], { cwd: resolve(SUITES[name].root), stdio: 'inherit', shell: process.platform === 'win32' }); // install-order-ok: runs after npm ci
  process.exit(r.status ?? 1);
}
