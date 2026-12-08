import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  CLI_SOURCE_ALIASES,
  CLI_SOURCE_ARGS,
  RUNNABLE_SCRAPER_SOURCES,
} from '../../../src/config/runnable-sources.js';

/**
 * OD-172 (2026-12-06, SEBI PR No. 76/2026): IPODhan publishes no grey market
 * premium and the scraper collects none. The class is "any scheduled or CLI
 * path that can still run a GMP fetch", so this asserts on the allow-list that
 * decides what `--source=` and `--source=all` run, and on the scraper's
 * package scripts, rather than on one call site.
 */
describe('OD-172: no runnable scraper source collects GMP', () => {
  it('the CLI allow-list has no gmp alias and no INVESTORGAIN_GMP target', () => {
    expect(Object.keys(CLI_SOURCE_ALIASES)).not.toContain('gmp');
    expect(Object.values(CLI_SOURCE_ALIASES)).not.toContain('INVESTORGAIN_GMP');
    expect(CLI_SOURCE_ARGS).not.toContain('gmp');
  });

  it('`--source=all` (every runnable source) contains no GMP source', () => {
    expect(RUNNABLE_SCRAPER_SOURCES).not.toContain('INVESTORGAIN_GMP');
    for (const source of RUNNABLE_SCRAPER_SOURCES) {
      expect(source).not.toMatch(/gmp|investorgain/i);
    }
    // Not vacuous: the sources the production cycle does run are still here.
    expect([...RUNNABLE_SCRAPER_SOURCES].sort()).toEqual(['BSE', 'CHITTORGARH', 'NSE']);
    expect(CLI_SOURCE_ARGS).toContain('all');
  });

  it('the scraper package exposes no GMP start script', () => {
    const pkg = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf-8')
    ) as { scripts: Record<string, string> };
    const gmpScripts = Object.entries(pkg.scripts).filter(
      ([name, cmd]) => /gmp|investorgain/i.test(name) || /--source=gmp|investorgain|gmp-/i.test(cmd)
    );
    expect(gmpScripts).toEqual([]);
  });
});
