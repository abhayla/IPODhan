/**
 * E-roe-tile-blank on the real database (ipodhan_test only): a return is proven only by a receipt of an
 * active document of a type read at the reader version that refuses pro forma tables, and a re-read
 * that no longer prints it removes the older receipt. E-reread-blanks-ratios: a re-read that fails, or
 * that reads a second copy of the type, does not take the proof away.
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

  const PROOF = { rowKey: '2026:RESTATED', fieldName: 'roe', value: '3.46' };
  const read = async () => {
    const { FinancialStatementsRepository } = await import('@ipodhan/shared/repositories/financial-statements-repository');
    return new FinancialStatementsRepository(db as never, {} as never).listReturnProofs(IPO);
  };
  /** One passed read on DOC, the fetch state pointing at it. */
  const passedRead = async (receiptOn: string) => {
    await db.execute(sql`DELETE FROM document_field_receipts WHERE document_id IN (${DOC}::uuid, ${COPY}::uuid)`);
    await db.execute(sql`UPDATE documents SET extraction_status = 'COMPLETED', extraction_error = NULL, is_active = true
                          WHERE ipo_id = ${IPO}::uuid`);
    await db.execute(sql`
      INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value)
      VALUES (${receiptOn}::uuid, 'financial_statements', '2026:RESTATED', 'roe', '3.46')`);
  };
  const setStatus = (status: string, error: string | null) =>
    db.execute(sql`UPDATE documents SET extraction_status = ${status}, extraction_error = ${error} WHERE id = ${DOC}::uuid`);

  it('counts the receipt of the copy that was read last, though the fetch state points at the other copy', async () => {
    await passedRead(COPY);
    expect(await read()).toEqual([PROOF]);
  });

  it.each([
    ['FAILED', 'w45_disagreement: PRICE_BAND_AD has no parseable unit @failed-at:extract_filing.py@2026-12-27a'],
    ['IN_PROGRESS', null],
    ['MANUAL_REVIEW', 'extractor: timed out'],
  ])('keeps the proof of the passed read while a later read of the same document is %s', async (status, error) => {
    await passedRead(DOC);
    await setStatus(status, error);
    expect(await read()).toEqual([PROOF]);
  });

  it('drops the proof of a document proven to be another IPO, a document queued as never read, and an inactive one', async () => {
    await passedRead(DOC);
    await setStatus('FAILED', 'PERSIST_FAILURE:1: persist: document_belongs_to_another_ipo: RHP document prints CIN X');
    expect(await read()).toEqual([]);
    await setStatus('PENDING', null);
    expect(await read()).toEqual([]);
    await setStatus('COMPLETED', null);
    await db.execute(sql`UPDATE documents SET is_active = false WHERE id = ${DOC}::uuid`);
    expect(await read()).toEqual([]);
  });
});
