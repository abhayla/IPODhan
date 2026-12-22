// D52 / OD-262: the clearing repair on ipodhan_test. Values and columns are the classes counted on staging on
// 23 Dec 2026 (financial_data ratios, ipos description) beside values the repair must leave alone.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { clearChittorgarhDocumentOnly } from '../../src/services/document-only-clear.js';

const RUN = Boolean(process.env.DATABASE_URL || process.env.TEST_DB_NAME);
const A = '00000000-0000-4000-8000-000000052001';

describe.skipIf(!RUN)('D52 clearing repair (ipodhan_test)', () => {
  let db: any;
  const q = async (text: ReturnType<typeof sql>) => ((await db.execute(text)) as { rows: any[] }).rows;
  async function wipe() {
    for (const t of ['ipo_field_plan', 'field_sources', 'field_sources_retired', 'financial_data', 'ipo_details']) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE ipo_id = ${A}::uuid`);
    }
    await db.execute(sql`DELETE FROM ipos WHERE id = ${A}::uuid`);
  }
  const wrote = (table: string, field: string, source: string) =>
    db.execute(sql`
      INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, updated_by)
      VALUES (${A}::uuid, ${table}, '', ${field}, ${source}, 100, 'TEST')`);

  beforeAll(async () => {
    db = await getTestDb();
    if ((await q(sql`SELECT current_database() AS d`))[0].d !== 'ipodhan_test') throw new Error('refusing a database that is not ipodhan_test');
  });
  afterAll(async () => {
    if (db) await wipe();
    await cleanupTestDb();
  });
  beforeEach(async () => {
    await wipe();
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, segment, offering_type, status, sector, company_description, lot_size)
      VALUES (${A}::uuid, 'Zzq052 Testco Limited', 'zzq052-testco', 'SME', 'IPO', 'OPEN', 'Technology', 'Text copied from a website.', 1200)`);
    await db.execute(sql`INSERT INTO financial_data (ipo_id, roe, net_worth) VALUES (${A}::uuid, 14.2, 120.5)`);
    await wrote('ipos', 'companyDescription', 'CHITTORGARH');
    await wrote('ipos', 'lotSize', 'CHITTORGARH'); // not document-only
    await wrote('financial_data', 'roe', 'CHITTORGARH');
    await wrote('financial_data', 'netWorth', 'DRHP'); // the document's own value
  });

  const values = async () =>
    (await q(sql`SELECT i.company_description AS d, i.lot_size AS lot, f.roe, f.net_worth AS nw
                   FROM ipos i JOIN financial_data f ON f.ipo_id = i.id WHERE i.id = ${A}::uuid`))[0];
  const chittorgarhRows = async () =>
    (await q(sql`SELECT field_name FROM field_sources WHERE ipo_id = ${A}::uuid AND source = 'CHITTORGARH' ORDER BY 1`)).map((r) => r.field_name);

  it('dry run reports per field and per IPO and writes nothing', async () => {
    const r = await clearChittorgarhDocumentOnly(db, { apply: false, ipoIds: [A] });
    expect(r.cleared).toEqual({ 'financial_data.roe': 1, 'ipos.companyDescription': 1 });
    expect(r.ipos['zzq052-testco']).toEqual(['financial_data.roe', 'ipos.companyDescription']);
    expect(r.failed).toEqual([]);
    expect((await values()).d).toBe('Text copied from a website.');
    expect(await chittorgarhRows()).toEqual(['companyDescription', 'lotSize', 'roe']);
  });

  it('apply blanks only the Chittorgarh document-only values, retires their provenance, and is re-runnable', async () => {
    const r = await clearChittorgarhDocumentOnly(db, { apply: true, ipoIds: [A] });
    expect(r.failed).toEqual([]);
    const after = await values();
    expect([after.d, after.roe, Number(after.lot), Number(after.nw)]).toEqual([null, null, 1200, 120.5]);
    expect(await chittorgarhRows()).toEqual(['lotSize']);
    expect(await q(sql`SELECT 1 FROM field_sources_retired WHERE ipo_id = ${A}::uuid`)).toHaveLength(2);
    expect((await clearChittorgarhDocumentOnly(db, { apply: false, ipoIds: [A] })).cleared).toEqual({});
  });
});
