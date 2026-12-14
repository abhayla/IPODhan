import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getTableColumns, getTableName } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { CHILD_ROW_TABLES } from '../../../../packages/shared/src/repositories/child-row-field-writer';
import { columnToCamelCase } from '../../../src/config/field-name-case.js';

// E-child-col-match: the plan walk names a field columnToCamelCase(manifest column). The child writer refuses a field the
// table has no property for (UNKNOWN_CHILD_COLUMN), so every manifest field of a table it serves must resolve.
// Exemption: ipo_valuation.ronw_weighted_3y (property ronwWeighted3y; no reader supplies it, tracked in E-child-tables-unserved).
const EXEMPT = new Set(['ipo_valuation.ronw_weighted_3y']);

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
      if (!(CHILD_ROW_TABLES as readonly string[]).includes(table) || EXEMPT.has(key)) continue;
      const column = rest.join('.');
      const cols = tables.get(table);
      const prop = columnToCamelCase(column);
      if (!cols || !(prop in cols) || cols[prop].name !== column) unresolved.push(`${key} -> ${prop}`);
    }
    expect(unresolved).toEqual([]);
  });

  it('the exemption is still needed (a stale exemption fails)', () => {
    for (const key of EXEMPT) {
      const [table, column] = key.split('.');
      const prop = columnToCamelCase(column);
      expect(prop in (tables.get(table) ?? {})).toBe(false);
    }
  });
});
