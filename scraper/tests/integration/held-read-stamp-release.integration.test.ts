import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import * as schema from '../../../packages/shared/src/db/schema';
import { clearHeldReadStamps } from '../../../packages/shared/src/repositories/ipo-field-plan-repository';

/** E-W12-unlock-held-stamp: the real SQL against real tables. Runs only against `ipodhan_test`. */
const DATABASE_URL = process.env.DATABASE_URL;
const IPO_ID = '00000000-0000-4000-8000-00000000c1ea';

describe.skipIf(!DATABASE_URL)('clearHeldReadStamps (ipodhan_test)', () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  async function cleanup() {
    await db.execute(sql`DELETE FROM ipo_field_plan WHERE ipo_id = ${IPO_ID}::uuid`);
    await db.execute(sql`DELETE FROM field_protection_metadata WHERE ipo_id = ${IPO_ID}::uuid`);
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO_ID}::uuid`);
  }

  async function plant(fieldName: string, cause: string | null, tableName = 'ipos', rowKey = '') {
    await db.execute(sql`
      INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, rank1_source, manifest_version, policy_origin, cause)
      VALUES (${IPO_ID}::uuid, ${tableName}, ${rowKey}, ${fieldName}, 'NSE', 1, 'MANIFEST', ${cause})`);
  }

  const causes = async () => Object.fromEntries(
    ((await db.execute(sql`SELECT field_name, cause FROM ipo_field_plan WHERE ipo_id = ${IPO_ID}::uuid`)).rows as Array<{ field_name: string; cause: string | null }>)
      .map((r) => [r.field_name, r.cause]));

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 2, options: '-c timezone=UTC' });
    const current = (await pool.query('select current_database()')).rows[0].current_database as string;
    if (current !== 'ipodhan_test') throw new Error(`Refusing to run: connected to '${current}', not 'ipodhan_test'.`);
    db = drizzle(pool, { schema });
  });
  afterAll(async () => { if (db) await cleanup(); await pool?.end(); });
  beforeEach(async () => {
    await cleanup();
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, category, status, registrar, sector)
      VALUES (${IPO_ID}::uuid, 'Held Stamp Release Limited', 'held-stamp-release-ipo', 'MAINBOARD', 'LISTED', 'Proof Registrar Ltd', 'Proof Sector')`);
    await plant('issueSize', '[held-read:LISTED|2] NSE: 503');
    await plant('lotSize', '[held-read:LISTED|2] ');
    await plant('faceValue', '[held-read:LISTED|2] ');
    await plant('sector', 'BSE: not listed');
  });

  it('strips the stamp, keeps the earlier cause, and keeps it on a field still held', async () => {
    await db.execute(sql`
      INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected) VALUES (${IPO_ID}::uuid, 'ipos', 'faceValue', true)`);
    expect(await clearHeldReadStamps(db as never, IPO_ID)).toBe(2);
    expect(await causes()).toEqual({ issueSize: 'NSE: 503', lotSize: null, faceValue: '[held-read:LISTED|2] ', sector: 'BSE: not listed' });
  });

  it('a single released field clears only that field', async () => {
    expect(await clearHeldReadStamps(db as never, IPO_ID, { tableName: 'ipos', fieldName: 'lotSize', rowKey: '' })).toBe(1);
    expect((await causes()).issueSize).toBe('[held-read:LISTED|2] NSE: 503');
  });
});
