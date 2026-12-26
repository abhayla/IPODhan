/**
 * The database guard on admin-locked values: every lockable column of every admin-editable table is
 * locked, then written by a program that is not the admin save. A new column or table without the
 * guard fails here. Run against a disposable database (docs/ops/prod-ops-recipes.md §7).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTableColumns, getTableName } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { ADMIN_ROW_TABLES, ADMIN_WRITABLE_TABLES } from '@ipodhan/shared/services/admin-field-write';
import { markAdminTransaction } from '@ipodhan/shared/services/admin-txn-mark';
import { NEVER_HELD_KEYS } from '@ipodhan/shared/services/field-hold';
import { getTestDb, cleanupTestDb } from '../test-utils/db';

const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-0000000010d1';

const TABLES = [
  { table: schema.ipos },
  { table: schema.ipoDetails },
  { table: schema.financialData },
  { table: schema.listingPerformance },
  { table: schema.ipoFinancials },
  { table: schema.ipoScores },
  { table: schema.documents, rowKey: 'id' },
  { table: schema.peerCompanies, rowKey: 'normalized_name' },
  { table: schema.ipoValuation, rowKey: 'pricing_event' },
];

let db: any;
const rows = async (q: ReturnType<typeof sql>) => (await db.execute(q)).rows as any[];
const ownerColumn = (name: string) => sql.raw(name === 'ipos' ? 'id' : 'ipo_id');
const rowText = async (name: string) =>
  (await rows(sql`SELECT to_jsonb(t) AS r FROM ${sql.raw(name)} t WHERE ${ownerColumn(name)} = ${IPO}::uuid`))[0].r;

/** A value of the column's type that differs from what is stored. */
async function otherValue(name: string, column: string): Promise<string> {
  const [c] = await rows(sql`SELECT data_type, udt_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${name} AND column_name = ${column}`);
  const col = `"${column}"`;
  switch (c.data_type) {
    case 'boolean': return `NOT COALESCE(${col}, false)`;
    case 'smallint': case 'integer': case 'bigint': case 'numeric': case 'double precision': case 'real':
      return `COALESCE(${col}, 0) + 1`;
    case 'date': return `COALESCE(${col}, DATE '2000-01-01') + 1`;
    case 'timestamp without time zone': case 'timestamp with time zone':
      return `COALESCE(${col}, TIMESTAMP '2000-01-01') + INTERVAL '1 day'`;
    case 'jsonb': case 'json': return `'{"other":1}'`;
    case 'ARRAY': return `'{x}'`;
    case 'uuid': return `gen_random_uuid()`;
    case 'USER-DEFINED':
      return `(SELECT e FROM unnest(enum_range(NULL::${c.udt_name})) e WHERE e IS DISTINCT FROM ${col} LIMIT 1)`;
    default: return `CASE WHEN ${col} = 'y' THEN 'z' ELSE 'y' END`;
  }
}

const setMode = (mode: 'log' | 'enforce') => db.execute(sql`UPDATE lock_guard_settings SET mode = ${mode}`);

async function cleanup() {
  await db.execute(sql`DELETE FROM locked_write_attempts WHERE ipo_id = ${IPO}::uuid`);
  await db.execute(sql`DELETE FROM field_protection_metadata WHERE ipo_id = ${IPO}::uuid`);
  for (const { table } of [...TABLES].reverse()) {
    const name = getTableName(table);
    await db.execute(sql`DELETE FROM ${sql.raw(name)} WHERE ${ownerColumn(name)} = ${IPO}::uuid`);
  }
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  db = await getTestDb();
  await cleanup();
  await db.execute(sql`INSERT INTO ipos (id, company_name, slug, category, status, open_date, close_date)
    VALUES (${IPO}::uuid, 'Lock Guard Test Ltd', 'lock-guard-test', 'SME', 'LISTED', '2026-08-26', '2026-08-28')`);
  // Each child row gets a value for every column the database demands and cannot default.
  for (const { table } of TABLES.slice(1)) {
    const name = getTableName(table);
    const needed = await rows(sql`SELECT column_name, data_type, udt_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ${name} AND is_nullable = 'NO' AND column_default IS NULL AND column_name <> 'ipo_id'`);
    const value = (c: any) =>
      c.data_type === 'USER-DEFINED' ? `(enum_range(NULL::${c.udt_name}))[1]`
      : c.data_type === 'date' ? `'2026-01-01'`
      : c.data_type.startsWith('timestamp') ? `'2026-01-01'`
      : c.data_type === 'jsonb' ? `'{}'`
      : c.data_type === 'boolean' ? 'false'
      : c.data_type === 'uuid' ? 'gen_random_uuid()'
      : `'1'`;
    const cols = ['ipo_id', ...needed.map((c) => `"${c.column_name}"`)].join(', ');
    const vals = [`'${IPO}'`, ...needed.map(value)].join(', ');
    await db.execute(sql.raw(`INSERT INTO ${name} (${cols}) VALUES (${vals})`));
  }
});

afterAll(async () => {
  if (!DATABASE_URL) return;
  await setMode('log');
  await cleanup();
  await cleanupTestDb();
});

describe.skipIf(!DATABASE_URL)('admin lock guard', () => {
  it('covers every table the admin can edit', async () => {
    const guarded = (await rows(sql`SELECT c.relname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE t.tgname = 'admin_lock_guard'`)).map((r) => r.relname);
    for (const t of [...ADMIN_WRITABLE_TABLES, ...ADMIN_ROW_TABLES]) expect(guarded).toContain(t);
    expect(guarded.sort()).toEqual(TABLES.map((t) => getTableName(t.table)).sort());
  });

  it.each(TABLES.map((t) => [getTableName(t.table), t] as const))(
    '%s: enforce keeps every locked column and records each attempt',
    async (name, { table, rowKey }) => {
      await setMode('enforce');
      const stored = await rowText(name);
      const holdTable = rowKey ? `${name}:${stored[rowKey]}` : name;
      const lockable = Object.entries(getTableColumns(table as typeof schema.ipos))
        .filter(([key, c]) => !NEVER_HELD_KEYS.has(key) && c.name !== 'ipo_id');
      await db.insert(schema.fieldProtectionMetadata).values(
        lockable.map(([fieldName]) => ({ ipoId: IPO, tableName: holdTable, fieldName, isProtected: true })) as never);

      const notRecorded: string[] = [];
      for (const [fieldName, c] of lockable) {
        const value = await otherValue(name, c.name);
        await db.execute(sql.raw(`UPDATE ${name} SET "${c.name}" = ${value}
          WHERE ${name === 'ipos' ? 'id' : 'ipo_id'} = '${IPO}'`));
        const seen = await rows(sql`SELECT 1 FROM locked_write_attempts
          WHERE ipo_id = ${IPO}::uuid AND table_name = ${holdTable} AND field_name = ${fieldName} AND mode = 'enforce'`);
        // A lock on the row-key column itself cannot move the row, so it is recorded like any other.
        if (seen.length !== 1) notRecorded.push(fieldName);
      }
      expect(notRecorded).toEqual([]);
      expect(await rowText(name)).toEqual(stored);
    },
    60_000
  );

  it('log mode records the attempt and lets the write through', async () => {
    await setMode('log');
    await db.execute(sql`UPDATE ipos SET company_name = 'Changed Ltd' WHERE id = ${IPO}::uuid`);
    const [seen] = await rows(sql`SELECT old_value, new_value, program, statement FROM locked_write_attempts
      WHERE ipo_id = ${IPO}::uuid AND mode = 'log'`);
    expect(seen).toMatchObject({ old_value: 'Lock Guard Test Ltd', new_value: 'Changed Ltd' });
    expect(seen.statement).toContain('UPDATE ipos');
    expect((await rowText('ipos')).company_name).toBe('Changed Ltd');
  });

  it('the admin transaction writes a locked value; the mark ends with the transaction', async () => {
    await setMode('enforce');
    await db.transaction(async (tx: any) => {
      await markAdminTransaction(tx);
      await tx.execute(sql`UPDATE ipos SET company_name = 'Admin Ltd' WHERE id = ${IPO}::uuid`);
    });
    await db.execute(sql`UPDATE ipos SET company_name = 'Scraper Ltd' WHERE id = ${IPO}::uuid`);
    expect((await rowText('ipos')).company_name).toBe('Admin Ltd');
  });

  it('the install check lists a locked field that no longer holds the admin value', async () => {
    await setMode('log');
    await db.execute(sql`DELETE FROM locked_write_attempts WHERE ipo_id = ${IPO}::uuid`);
    const saved = async (fieldName: string, newValue: string) => db.insert(schema.auditLogs).values(
      { adminUser: 'test', actionType: 'Field Updated', ipoId: IPO, tableName: 'ipos', fieldName, newValue } as never);
    await saved('companyName', 'What The Admin Saved Ltd');
    await saved('openDate', '2026-08-26');
    await db.execute(sql`SELECT admin_lock_drift()`);
    const found = await rows(sql`SELECT field_name, old_value FROM locked_write_attempts WHERE ipo_id = ${IPO}::uuid AND mode = 'drift'`);
    expect(found).toEqual([{ field_name: 'companyName', old_value: 'What The Admin Saved Ltd' }]);
    await db.execute(sql`DELETE FROM audit_logs WHERE ipo_id = ${IPO}::uuid`);
  });
});
