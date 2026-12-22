import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getTableColumns, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from '../db/schema';
import { NEW_FIELDS } from './new-field-registry';
import { fieldGroupOf, rankTiers } from './rank-rules/rank-rule-lookup';
import { SEED_RANK_RULES } from './rank-rules/rank-rule-seed';
import { RULE_SET_KEYS } from './rank-rules/rank-rule-types';

// Coverage check (spec row 1b): a new page field cannot ship without its storage, contract, write
// check and rank row, and a new column cannot ship without a field that owns it.

const columns = new Map<string, Set<string>>(
  Object.values(schema as Record<string, unknown>)
    .filter((t): t is PgTable => is(t, PgTable))
    .map((t) => [getTableName(t), new Set(Object.values(getTableColumns(t)).map((c) => c.name))]),
);
const claimed = new Set(NEW_FIELDS.flatMap((f) => Object.entries(f.storage).flatMap(([t, cols]) => cols.map((c) => `${t}.${c}`))));
const BOOKKEEPING = new Set(['id', 'ipo_id', 'source_row_id', 'created_at', 'updated_at']);

// Stored rows of the spec table: 1-15 from section 1, 21-26 from the mockup v2 top-up. 16-20 are computed.
const STORED_SPEC_ROWS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 21, 22, 23, 24, 25, 26];

const MIGRATIONS = join(__dirname, '../../../../web/drizzle/migrations');
function migrationColumns(): string[] {
  const file = readdirSync(MIGRATIONS).find((f) => f.startsWith('20261222181438_') && f.endsWith('.sql'))!;
  const sql = readFileSync(join(MIGRATIONS, file), 'utf8');
  const added = [...sql.matchAll(/ALTER TABLE "(\w+)" ADD COLUMN "(\w+)"/g)].map((m) => `${m[1]}.${m[2]}`);
  const created = [...sql.matchAll(/CREATE TABLE "(\w+)" \(([\s\S]*?)\n\);/g)].flatMap((m) =>
    [...m[2].matchAll(/^\t"(\w+)" /gm)].map((c) => `${m[1]}.${c[1]}`),
  );
  return [...added, ...created];
}

describe('new page field coverage (D51-D55)', () => {
  it('every stored spec row has a registry entry, and keys are unique', () => {
    const rows = new Set(NEW_FIELDS.flatMap((f) => f.specRows));
    expect(STORED_SPEC_ROWS.filter((r) => !rows.has(r))).toEqual([]);
    expect(new Set(NEW_FIELDS.map((f) => f.key)).size).toBe(NEW_FIELDS.length);
  });

  it('every entry names existing columns, a contract, a write check and a rank row in every rule set', () => {
    const missing: string[] = [];
    for (const f of NEW_FIELDS) {
      for (const [table, cols] of Object.entries(f.storage)) {
        for (const c of cols) if (!columns.get(table)?.has(c)) missing.push(`${f.key}: no column ${table}.${c}`);
      }
      if (!f.schema || typeof f.check !== 'function') missing.push(`${f.key}: no contract or write check`);
      if (fieldGroupOf(f.key) !== f.group) missing.push(`${f.key}: rank group is not ${f.group}`);
      for (const key of RULE_SET_KEYS) {
        // An SME set with no exchange or no document for a narrowed field would leave it Awaited for ever.
        if (key !== 'SME_ANY_VENUE' && rankTiers(SEED_RANK_RULES, key, f.key).every((t) => t.includes('LEGACY'))) missing.push(`${f.key}: no source in ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('every column the new-field migration adds is owned by a field', () => {
    const cols = migrationColumns();
    expect(cols.length).toBeGreaterThan(40);
    expect(cols.filter((c) => !BOOKKEEPING.has(c.split('.')[1]) && !claimed.has(c))).toEqual([]);
  });
});
