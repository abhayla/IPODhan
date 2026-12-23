// E-doc: Oswal-shaped rows (no document record) on an upcoming IPO with an RHP on file, read from ipodhan_test.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { loadFigureEvidence } from '@ipodhan/shared/repositories/final-figure-evidence';
import { gateStatements } from '@ipodhan/shared/utils/final-figures';

const RUN = Boolean(process.env.DATABASE_URL || process.env.TEST_DB_NAME);
const IPO = '00000000-0000-4000-8000-000000061001';
const RHP = '00000000-0000-4000-8000-000000061101';

describe.skipIf(!RUN)('final figure evidence (ipodhan_test)', () => {
  let db: any;
  const wipe = async () => {
    await db.execute(sql`DELETE FROM field_protection_metadata WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`DELETE FROM documents WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
  };
  beforeAll(async () => {
    db = await getTestDb();
    await wipe();
    await db.execute(sql`INSERT INTO ipos (id, company_name, slug, segment, offering_type, status)
      VALUES (${IPO}::uuid, 'Zzq061 Testco Limited', 'zzq061-testco', 'SME', 'IPO', 'UPCOMING')`);
    await db.execute(sql`INSERT INTO documents (id, ipo_id, type, title, url, is_active)
      VALUES (${RHP}::uuid, ${IPO}::uuid, 'RHP', 'RHP', 'https://example.test/zzq061.pdf', true)`);
    await db.execute(sql`INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value)
      VALUES (${RHP}::uuid, 'financial_statements', '2025:RESTATED', 'pat', '33.91')`);
    await db.execute(sql`INSERT INTO field_protection_metadata (table_name, field_name, ipo_id, is_protected)
      VALUES ('financial_data', 'eps', ${IPO}::uuid, true)`);
  });
  afterAll(async () => {
    if (db) await wipe();
    await cleanupTestDb();
  });

  it('reads documents, receipts and admin holds, and blanks what no document record ties', async () => {
    const evidence = await loadFigureEvidence(db, IPO);
    expect(evidence.documentTypes).toEqual(['RHP']);
    expect([...evidence.adminHeld]).toEqual(['financial_data.eps']);
    const out = gateStatements({ status: 'UPCOMING' }, [{ fiscalYear: 2025, basis: 'RESTATED', revenue: '586.69', pat: '33.91' }], evidence);
    expect(out.final[0]).toMatchObject({ revenue: null, pat: '33.91' });
  });
});
