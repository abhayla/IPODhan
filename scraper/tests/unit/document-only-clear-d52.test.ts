// Review 20261223-R-PR2047-1 findings W1 and W2, and the "current IPO" set the dry run reports ratios for.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { clearableColumn, isCurrentIpo } from '../../src/services/document-only-clear.js';
import { withoutDocumentOnlyIpoFields } from '../../src/services/document-only-fields.js';

describe('D52 clear: which columns it may blank', () => {
  it('never ipo_valuation, which holds one row per pricing event (W1)', () => {
    expect(clearableColumn('ipo_valuation', '', 'peAtCap')).toBeNull();
    expect(clearableColumn('financial_data', '', 'roe')).toEqual({ property: 'roe', sqlColumn: 'roe' });
  });
});

describe('D52: hand-run Chittorgarh tools never hand a document-only ipos field to the writer (W2)', () => {
  it('drops the document-only fields and keeps the rest', () => {
    const out = withoutDocumentOnlyIpoFields({ companyName: 'Zzq Ltd', lotSize: 1200, companyDescription: 'text', objectives: [] });
    expect(out).toEqual({ companyName: 'Zzq Ltd', lotSize: 1200 });
  });

  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : [];
    });

  it('every script call of upsertIPO with CHITTORGARH goes through that filter', () => {
    const roots = [join(__dirname, '../../src/scripts'), join(__dirname, '../../scripts')];
    const calls = roots.flatMap(files).flatMap((path) =>
      readFileSync(path, 'utf8')
        .split('\n')
        .filter((line) => /upsertIPO\(.*'CHITTORGARH'/.test(line))
        .map((line) => ({ path, line }))
    );
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls.filter((c) => !/upsertIPO\(\s*\w+,\s*(withoutDocumentOnlyIpoFields\(|allowed\b)/.test(c.line))).toEqual([]);
  });
});

describe('D52 dry run: the IPOs whose missing ratios are listed', () => {
  it.each([
    ['UPCOMING', null, true],
    ['OPEN', '2026-12-24', true],
    ['CLOSED', '2026-12-20', true],
    ['LISTED', '2026-11-23', true],
    ['LISTED', '2026-11-21', false],
    ['LISTED', null, false],
  ])('%s closing %s -> %s', (status, closeDate, expected) => {
    expect(isCurrentIpo(status, closeDate, '2026-12-23')).toBe(expected);
  });
});
