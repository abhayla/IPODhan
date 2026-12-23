/**
 * E-roe-tile-blank on the real database (ipodhan_test only): a return is proven only by a receipt of a
 * COMPLETED, active document read at the reader version that refuses pro forma tables, and a re-read
 * that no longer prints it removes the older receipt.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';

const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-0000000e0e01';
const DOC = '00000000-0000-4000-8000-0000000e0e02';
const COPY = '00000000-0000-4000-8000-0000000e0e03';
let db: Awaited<ReturnType<typeof getTestDb>>;
const rows = (r: any) => (r.rows ?? r) as any[];

describe.skipIf(!DATABASE_URL)('return proofs (ipodhan_test)', () => {
  beforeAll(async () => {
    db = await getTestDb();
    const name = rows(await db.execute(sql`SELECT current_database() AS d`))[0].d;
    if (name !== 'ipodhan_test') throw new Error(`refusing to run against ${name}`);
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, status, segment)
      VALUES (${IPO}::uuid, 'Proof Test Ltd', 'proof-test-returns-ltd', 'LISTED', 'MAINBOARD')`);
    await db.execute(sql`
      INSERT INTO documents (id, ipo_id, type, title, url, extraction_status, sequence_number)
      VALUES (${DOC}::uuid, ${IPO}::uuid, 'RHP', 'proof rhp', 'https://example.test/proof-rhp.pdf', 'COMPLETED', 1)`);
    await db.execute(sql`
      INSERT INTO document_fetch_state (ipo_id, doc_type, state, document_id, extractor_version)
      VALUES (${IPO}::uuid, 'RHP', 'EXTRACTED', ${DOC}::uuid, 'extract_filing.py@2026-12-24g')`);
    await db.execute(sql`
      INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value)
      VALUES (${DOC}::uuid, 'financial_statements', '2025:RESTATED', 'roe', '4.45'),
             (${DOC}::uuid, 'financial_statements', '2025:RESTATED', 'pat', '2')`);
  });

  afterAll(async () => {
    if (!db) return;
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
    await cleanupTestDb();
  });

  it('proves nothing from an older read, proves the current read, and drops a return no longer printed', async () => {
    const { FinancialStatementsRepository } = await import('@ipodhan/shared/repositories/financial-statements-repository');
    const { dropReturnReceipts } = await import('../../src/services/filing-auto-persist');
    const repo = new FinancialStatementsRepository(db as never, {} as never);

    expect(await repo.listReturnProofs(IPO)).toEqual([]);

    await db.execute(sql`UPDATE document_fetch_state SET extractor_version = 'extract_filing.py@2026-12-24j' WHERE document_id = ${DOC}::uuid`);
    expect(await repo.listReturnProofs(IPO)).toEqual([{ rowKey: '2025:RESTATED', fieldName: 'roe', value: '4.45' }]);

    await db.transaction(async (tx) => dropReturnReceipts(tx as never, DOC));
    expect(await repo.listReturnProofs(IPO)).toEqual([]);
    // A second copy of the same type loses its older return receipt too (the version is kept per type).
    await db.execute(sql`
      INSERT INTO documents (id, ipo_id, type, title, url, extraction_status, sequence_number)
      VALUES (${COPY}::uuid, ${IPO}::uuid, 'RHP', 'proof rhp copy', 'https://example.test/proof-rhp-2.pdf', 'COMPLETED', 2)`);
    await db.execute(sql`
      INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value)
      VALUES (${DOC}::uuid, 'financial_statements', '2025:RESTATED', 'roe', '4.45')`);
    await db.transaction(async (tx) => dropReturnReceipts(tx as never, COPY));
    expect(await repo.listReturnProofs(IPO)).toEqual([]);
    const left = rows(await db.execute(sql`SELECT field_name FROM document_field_receipts WHERE document_id = ${DOC}::uuid`));
    expect(left.map((r) => r.field_name)).toEqual(['pat']);
  });
});
