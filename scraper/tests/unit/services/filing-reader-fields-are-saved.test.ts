/**
 * A value a filing reader produces must reach a column, or be listed here as deliberately ignored.
 *
 * `ipos.objectives` was read, checked and put on the write payload, and `upsertIPO` dropped it because its
 * column list did not name it. No test failed and no page showed it. The three checks below cover the three
 * places a name can vanish without an error.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getTableColumns } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';

const root = join(__dirname, '../../..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const persister = read('src/services/filing-persister.ts');
const keysAssigned = (source: string, pattern: RegExp) => [...new Set([...source.matchAll(pattern)].map((m) => m[1]!))].sort();

/** Extractor fields that carry no value for a column. */
const IGNORED_READER_FIELDS: Readonly<Record<string, string>> = {
  headline_skipped_reason: 'says why the headline was not read; a diagnostic, not a value',
};

describe('every value a filing reader produces is saved or deliberately ignored', () => {
  it('every `ipos` value the filing persister offers is in the column list upsertIPO saves', () => {
    const block = /const ipoData: Partial<IPOInsert> = \{\n([\s\S]*?)\n {6}\} as any;/.exec(read('src/services/data-persister.ts'));
    expect(block, 'the ipoData column list moved: update this test').not.toBeNull();
    const saved = new Set(keysAssigned(block![1]!, /^ {8}(\w+)(?=[:,])/gm));
    const offered = keysAssigned(persister, /iposCandidate\.(\w+) =(?!=)/g);
    expect(offered.length).toBeGreaterThan(10);
    expect(offered.filter((k) => !saved.has(k))).toEqual([]);
  });

  it('every `ipo_details` value the persister marks is a real column (the insert drops an unknown key silently)', () => {
    const columns = new Set(Object.keys(getTableColumns(schema.ipoDetails)));
    const marked = keysAssigned(persister, /\bmark\('(\w+)'|\bdetails\.(\w+) =(?!=)/g).filter(Boolean);
    expect(marked.length).toBeGreaterThan(10);
    expect(marked.filter((k) => !columns.has(k))).toEqual([]);
  });

  it('every field the Python readers emit by name is read by the scraper', () => {
    const scripts = readdirSync(join(root, 'scripts')).filter((f) => f.endsWith('.py') && !f.startsWith('test_'));
    const emitted = keysAssigned(scripts.map((f) => read(`scripts/${f}`)).join('\n'), /emit\.(?:put|null)\(\s*"([a-z0-9_]+)"/g);
    const code = (readdirSync(join(root, 'src'), { recursive: true }) as string[])
      .filter((f) => /\.(ts|mjs)$/.test(f))
      .map((f) => read(`src/${f}`))
      .join('\n');
    expect(emitted.length).toBeGreaterThan(50);
    expect(emitted.filter((n) => !(n in IGNORED_READER_FIELDS) && !new RegExp(`['"\`.]${n}\\b|\\b${n}:`).test(code))).toEqual([]);
  });
});
