import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * E-A36c ratchet: every place that can CREATE an ipos row, or call the persister's create path (`upsertIPO`),
 * is listed with a count and a reason. `upsertIPO` runs only guardLotEconomics before its create, not the OD-21
 * gate (runPreRankChecks) the consolidation door runs, so a new caller of it is a new weaker create door.
 * A new site, or a changed count, fails this test until it is listed with the reason it is safe.
 * Keyed on file + call count (not line numbers); the definition and comment lines are not counted.
 */
const ROOT = path.resolve(__dirname, '../../..');
const TREES = ['src', 'scripts'];

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []
  );
}

function count(pattern: RegExp): Record<string, number> {
  const out: Record<string, number> = {};
  for (const tree of TREES) {
    for (const file of walk(path.join(ROOT, tree))) {
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
      const n = lines.filter((l) => pattern.test(l)).length;
      if (n > 0) out[path.relative(ROOT, file).split(path.sep).join('/')] = n;
    }
  }
  return out;
}

const CREATE_SITES: Record<string, { n: number; why: string }> = {
  'src/services/data-consolidation-orchestrator.ts': { n: 1, why: 'main door: runs the OD-21 gate (runPreRankChecks) first' },
  'src/services/data-persister.ts': { n: 2, why: 'opening-day writer (own strict gate) and the upsertIPO create branch (callers listed below)' },
  'src/services/base-scraper-orchestrator.ts': { n: 1, why: 'dead file, no importer' },
};

const UPSERT_CALLERS: Record<string, { n: number; why: string }> = {
  'src/base/BaseScraperOrchestrator.ts': { n: 2, why: 'existing-row fallback (a NEW IPO is not passed, E-A36c) and the flag-off branch' },
  'src/services/filing-persister.ts': { n: 1, why: 'always passes an existing row' },
  'src/scripts/force-nse-scrape.ts': { n: 1, why: 'manual script' },
  'src/scripts/test-nse-transform.ts': { n: 1, why: 'manual script' },
  'src/scripts/backfill-description-sector.ts': { n: 1, why: 'manual script' },
  'src/scripts/backfill-stuck-listing.ts': { n: 1, why: 'manual script' },
  'src/scripts/ingest-historical-ipo.ts': { n: 1, why: 'manual script' },
  'scripts/reconcile-stuck-closed.ts': { n: 1, why: 'manual workflow with --apply; its pre row can be null, so it can create' },
  'scripts/backfill-bse-historical.ts': { n: 1, why: 'manual backfill script' },
};

const expected = (m: Record<string, { n: number }>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.n]));

describe('create-door ratchet (E-A36c)', () => {
  it('every ipoRepository.create( site is listed with its count', () => {
    expect(count(/[iI]poRepository\.create\(/)).toEqual(expected(CREATE_SITES));
  });

  it('every upsertIPO( call is listed with its count (definition and comments excluded)', () => {
    expect(count(/(?<!function\s)(?<![\w.])upsertIPO\(/)).toEqual(expected(UPSERT_CALLERS));
  });
});
