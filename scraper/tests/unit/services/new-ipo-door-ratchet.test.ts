import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * E-A36b ratchet: a door that creates an IPO from a consolidation call carries the sentinel ipoId 'new'.
 * Every such door must record the refusals the call held back (`deferredFailures`) once its row exists, or
 * a brand-new IPO's gate refusal leaves no failure record. A file that passes `'new'` to a consolidation
 * call must be listed here with the way it records them; a third door fails this test until it is added.
 */
const SRC = path.resolve(__dirname, '../../../src');

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []
  );
}

const DOORS: Record<string, RegExp> = {
  'services/data-consolidation-orchestrator.ts': /recordDeferredFailures\(/,
  'scheduler/opening-day-discovery.ts': /recordDeferredFailures\(/,
};

describe('every create door that passes ipoId "new" records its held refusals', () => {
  const doors = walk(SRC)
    .filter((f) => /ipoId:\s*[^,\n]*(\?\?|\|\|)\s*'new'/.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(SRC, f).split(path.sep).join('/'))
    .sort();

  it('the doors found by scanning scraper/src are exactly the listed ones', () => {
    expect(doors).toEqual(Object.keys(DOORS).sort());
  });

  it.each(Object.entries(DOORS))('%s calls the recording helper', (file, pattern) => {
    expect(fs.readFileSync(path.join(SRC, file), 'utf8')).toMatch(pattern);
  });
});
