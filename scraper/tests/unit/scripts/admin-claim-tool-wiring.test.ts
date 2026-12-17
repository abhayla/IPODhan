import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// W8c: every repair tool that files an ADMIN claim must count claim failures and print the tally line, so a
// refused or failed claim is never only a console warning (signal-ownership R1). A source-level guard: these
// scripts run main() on import, so the wiring is read, not executed.
const ROOT = resolve(__dirname, '../../../..');
const TOOLS = [
  'scraper/scripts/repair-face-value-band-chittorgarh.ts',
  'scraper/scripts/backfill-price-bands.ts',
  'scraper/scripts/backfill-lot-size-from-chittorgarh.ts',
  'web/scripts/manual-data-entry-helper.ts',
];

describe('ADMIN claim tools count their claim failures', () => {
  for (const tool of TOOLS) {
    it(`${tool} tallies and prints claim failures`, () => {
      const src = readFileSync(resolve(ROOT, tool), 'utf8');
      expect(src).toContain('new AdminClaimTally()');
      expect(src).toContain('summaryLine()');
      expect(src).not.toMatch(/console\.warn\('ADMIN claim refused/);
      expect(src).not.toMatch(/'ADMIN claim refused'\)/);
    });
  }
  it('update-priority-lot-sizes is retired (it hard-coded lot size 1)', () => {
    expect(existsSync(resolve(ROOT, 'web/scripts/update-priority-lot-sizes.ts'))).toBe(false);
    expect(readFileSync(resolve(ROOT, 'web/package.json'), 'utf8')).not.toContain('update-priority-lot-sizes');
  });
});
