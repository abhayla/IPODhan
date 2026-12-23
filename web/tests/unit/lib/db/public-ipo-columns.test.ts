/**
 * OD-172: the retired `ipos` GMP columns must never be fetched by a web read.
 * The guard is at the query: every full-row read of `ipos` selects
 * PUBLIC_IPO_COLUMNS, so a later `...row` into JSON or client props cannot leak them.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it, expect } from 'vitest';
import { getTableColumns } from 'drizzle-orm';
import { ipos, ipoDetails } from '@ipodhan/shared/db/schema';
import { PUBLIC_IPO_COLUMNS } from '@/lib/db/public-ipo-columns';
import { INTERNAL_IPO_COLUMNS } from '@/lib/db/internal-ipo-columns';
import { RETIRED_IPO_COLUMNS } from '@/lib/db/retired-ipo-columns';
import { adminVisibleColumns, retiredColumnsIn } from '@/lib/admin/admin-visible-columns';

const WEB_ROOT = join(__dirname, '../../../..');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === '.next' || name === '_archived') continue;
      out.push(...sourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

describe('PUBLIC_IPO_COLUMNS', () => {
  it('holds every ipos column except the retired GMP and internal source columns', () => {
    const all = Object.keys(getTableColumns(ipos));
    const kept = Object.keys(PUBLIC_IPO_COLUMNS);
    for (const retired of RETIRED_IPO_COLUMNS) {
      expect(all).toContain(retired);
      expect(kept).not.toContain(retired);
    }
    expect(kept.length).toBe(all.length - RETIRED_IPO_COLUMNS.length - INTERNAL_IPO_COLUMNS.length);
  });
});

describe('admin column helpers', () => {
  it('hides the retired columns for ipos and leaves other tables whole', () => {
    expect(Object.keys(adminVisibleColumns(ipos))).toEqual(
      Object.keys(getTableColumns(ipos)).filter((key) => !(RETIRED_IPO_COLUMNS as readonly string[]).includes(key)),
    );
    expect(Object.keys(adminVisibleColumns(ipoDetails))).toEqual(Object.keys(getTableColumns(ipoDetails)));
  });

  it('names a write to a retired ipos column and ignores other tables', () => {
    expect(retiredColumnsIn(ipos, { companyName: 'X', gmpPrice: 10 })).toEqual(['gmpPrice']);
    expect(retiredColumnsIn(ipos, { companyName: 'X' })).toEqual([]);
    expect(retiredColumnsIn(ipoDetails, { gmpPrice: 10 })).toEqual([]);
  });
});

describe('no web read fetches the full ipos row', () => {
  const files = [...sourceFiles(join(WEB_ROOT, 'app')), ...sourceFiles(join(WEB_ROOT, 'lib'))];

  it('finds the source tree', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('never pairs a bare select() or returning() with the ipos table', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const code = readFileSync(file, 'utf8').replace(/^\s*(\*|\/\/).*$/gm, '');
      const rel = relative(WEB_ROOT, file);
      if (/\.select\(\)\s*(?:\/\/[^\n]*\n\s*)?\.from\((?:schema\.)?ipos\)/.test(code)) offenders.push(`${rel}: select().from(ipos)`);
      if (/\bipo:\s*(?:schema\.)?ipos\s*,/.test(code)) offenders.push(`${rel}: { ipo: ipos }`);
      if (/\.(?:insert|update|delete)\((?:schema\.)?ipos\)[^;]*?\.returning\(\)/s.test(code)) offenders.push(`${rel}: returning() on ipos`);
    }
    expect(offenders).toEqual([]);
  });
});
