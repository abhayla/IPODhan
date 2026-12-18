import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getTableColumns, getTableName } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { CHILD_ROW_TABLES } from '../../../../packages/shared/src/repositories/child-row-field-writer';
import { columnToCamelCase } from '../../../src/config/field-name-case.js';

// E-child-col-match: the plan walk names a field columnToCamelCase(manifest column). The child writer refuses a field the
// table has no property for (UNKNOWN_CHILD_COLUMN), so every manifest field of a table it serves must resolve.
// E-child-tables-unserved: a column with `_<digit>` (ronw_weighted_3y -> ronwWeighted3y) used to resolve to a name the
// table has no property for (`ronwWeighted_3y`), so the writer refused it; no exemption remains.

const manifest = JSON.parse(readFileSync(new URL('../../../config/field-manifest.json', import.meta.url), 'utf8')) as { fields: Record<string, unknown> };
const tables = new Map<string, Record<string, { name: string }>>();
for (const value of Object.values(schema)) {
  try {
    const name = getTableName(value as never);
    if (name) tables.set(name, getTableColumns(value as never) as never);
  } catch {
    /* not a table */
  }
}

describe('manifest fields of child-writer tables resolve to a schema property', () => {
  it('every field of a child-writer table is a property named columnToCamelCase(column)', () => {
    const unresolved: string[] = [];
    for (const key of Object.keys(manifest.fields)) {
      const [table, ...rest] = key.split('.');
      if (!(CHILD_ROW_TABLES as readonly string[]).includes(table)) continue;
      const column = rest.join('.');
      const cols = tables.get(table);
      const prop = columnToCamelCase(column);
      if (!cols || !(prop in cols) || cols[prop].name !== column) unresolved.push(`${key} -> ${prop}`);
    }
    expect(unresolved).toEqual([]);
  });

  it('every manifest table is served by the child writer, is ipos, or is named below with its own writer', () => {
    // Tables whose rows their own persister writes and whose manifest fields the child writer cannot key
    // (multi-row, no IPO-level row key). Shrink-only: serve one, then delete its line.
    const OWN_WRITER = new Set(['ipos', 'brlm_track_record', 'promoter_acquisition_ranges', 'documents', 'registrars']);
    const unserved = new Set<string>();
    for (const key of Object.keys(manifest.fields)) {
      const table = key.split('.')[0];
      if (!(CHILD_ROW_TABLES as readonly string[]).includes(table) && !OWN_WRITER.has(table)) unserved.add(table);
    }
    expect([...unserved]).toEqual([]);
  });

  // OD-244: the quote columns are job-owned (listing step + 15-minute price job), so the walk plans no row for
  // them; listing_performance stays a served child table for the fields that remain walk-planned.
  it('listing_performance quote columns are job-owned: not in the manifest, so no plan row', () => {
    expect(CHILD_ROW_TABLES).toContain('listing_performance');
    for (const c of ['current_price_bse', 'current_price_nse']) {
      expect(Object.keys(manifest.fields)).not.toContain(`listing_performance.${c}`);
    }
  });
});
