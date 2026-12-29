/**
 * E-reread-old-figure-returns on the real database (ipodhan_test only), through the real status writer
 * and the real document upsert: an outdated or unproven ROE or RoNW never comes back.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';

const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-0000000e0f01';
const DOC = '00000000-0000-4000-8000-0000000e0f02';
const COPY = '00000000-0000-4000-8000-0000000e0f03';
const URL_A = 'https://example.test/outdated-returns.pdf';
const OLD = 'a'.repeat(64);
const NEW = 'b'.repeat(64);
const ANOTHER = 'PERSIST_FAILURE:1: persist: document_belongs_to_another_ipo: RHP document prints CIN X';
const ROE = { rowKey: '2026:RESTATED', fieldName: 'roe', value: '3.46' };
const RONW = { rowKey: '2026:RESTATED', fieldName: 'ronw', value: '3.35' };
let db: any;
const rows = (r: any) => (r.rows ?? r) as any[];

const proofs = async () => {
  const { loadReturnProofs } = await import('@ipodhan/shared/repositories/return-proofs');
  const found = await loadReturnProofs(db, [IPO]);
  return found.map((p) => `${p.fieldName}=${p.value}`).sort();
};
const write = async (args: Record<string, unknown>) => {
  const { buildAutoPersistDeps } = await import('../../src/services/filing-auto-persist');
  await buildAutoPersistDeps({} as never).setDocumentExtractionState({ documentId: DOC, ...args } as never);
};
const replace = async (sha256: string, type = 'RHP') => {
  const { DocumentRepository } = await import('../../../packages/shared/src/repositories/document-repository');
  const repo = new DocumentRepository(db, { del: async () => 1, get: async () => null, setex: async () => 'OK' } as never);
  await repo.upsertDocument({ ipoId: IPO, type, title: 'rhp', url: URL_A, sha256, extractionStatus: 'PENDING', isActive: true } as never);
};
const status = async () => rows(await db.execute(sql`SELECT extraction_status AS s FROM documents WHERE id = ${DOC}::uuid`))[0].s;
const receipt = (documentId: string, r: typeof ROE) => db.execute(sql`
  INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value)
  VALUES (${documentId}::uuid, 'financial_statements', ${r.rowKey}, ${r.fieldName}, ${r.value})`);
const copy = (sha: string) => db.execute(sql`
  INSERT INTO documents (id, ipo_id, type, title, url, sha256, extraction_status, sequence_number)
  VALUES (${COPY}::uuid, ${IPO}::uuid, 'RHP', 'copy', ${URL_A + '?copy'}, ${sha}, 'COMPLETED', 2)`);

describe.skipIf(!DATABASE_URL)('outdated returns (ipodhan_test)', () => {
  beforeAll(async () => {
    db = await getTestDb();
    const name = rows(await db.execute(sql`SELECT current_database() AS d`))[0].d;
    if (name !== 'ipodhan_test') throw new Error(`refusing to run against ${name}`);
  });
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, status, segment)
      VALUES (${IPO}::uuid, 'Outdated Returns Ltd', 'outdated-returns-ltd', 'OPEN', 'MAINBOARD')`);
    await db.execute(sql`
      INSERT INTO documents (id, ipo_id, type, title, url, sha256, extraction_status, sequence_number)
      VALUES (${DOC}::uuid, ${IPO}::uuid, 'RHP', 'rhp', ${URL_A}, ${OLD}, 'COMPLETED', 1)`);
    await db.execute(sql`
      INSERT INTO document_fetch_state (ipo_id, doc_type, state, document_id, extractor_version)
      VALUES (${IPO}::uuid, 'RHP', 'EXTRACTED', ${DOC}::uuid, 'extract_filing.py@2026-12-27a')`);
    await receipt(DOC, ROE);
    await receipt(DOC, RONW);
  });
  afterAll(async () => {
    if (!db) return;
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
    await cleanupTestDb();
  });

  it('a file refused as another IPO stays hidden after a later failure with another reason', async () => {
    await write({ status: 'FAILED', error: ANOTHER });
    await write({ status: 'FAILED', error: 'extractor: timed out' });
    expect(await proofs()).toEqual([]);
  });

  it('a row already stored as refused stays hidden when the next failure overwrites the refusal', async () => {
    await db.execute(sql`UPDATE documents SET extraction_status = 'FAILED', extraction_error = ${ANOTHER} WHERE id = ${DOC}::uuid`);
    await write({ status: 'FAILED', error: 'extractor: timed out' });
    expect(await proofs()).toEqual([]);
  });

  // A replaced file: the old bytes prove nothing about the new ones, whatever the document's status.
  it.each([
    ['PENDING', null, 'PENDING'],
    ['IN_PROGRESS', null, 'IN_PROGRESS'],
    ['COMPLETED', null, 'PENDING'],
    ['FAILED', 'extractor: timed out', 'FAILED'],
    ['MANUAL_REVIEW', 'extractor: timed out', 'MANUAL_REVIEW'],
    ['FAILED', ANOTHER, 'FAILED'],
  ])('a replaced file of a current IPO stored as %s (%s) shows no old return and ends %s', async (from, error, to) => {
    await db.execute(sql`UPDATE documents SET extraction_status = ${from}, extraction_error = ${error} WHERE id = ${DOC}::uuid`);
    await replace(NEW);
    expect(await proofs()).toEqual([]);
    expect(await status()).toBe(to);
    await write({ status: 'FAILED', error: 'extractor: timed out' });
    expect(await proofs()).toEqual([]);
  });

  it('an admin hold on the document status wins: nothing is queued and the old return still goes', async () => {
    await db.execute(sql`
      INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected)
      VALUES (${IPO}::uuid, ${'documents:' + DOC}, 'extractionStatus', true)`);
    await replace(NEW);
    expect(await status()).toBe('COMPLETED');
    expect(await proofs()).toEqual([]);
  });

  it('an older IPO is not queued again, and its replaced file shows no old return', async () => {
    await db.execute(sql`UPDATE ipos SET status = 'LISTED', close_date = '2020-01-10' WHERE id = ${IPO}::uuid`);
    await replace(NEW);
    expect(await status()).toBe('COMPLETED');
    expect(await proofs()).toEqual([]);
  });

  it('the same bytes change nothing', async () => {
    await replace(OLD);
    expect(await status()).toBe('COMPLETED');
    expect(await proofs()).toEqual(['roe=3.46', 'ronw=3.35']);
  });

  it('another document type resolving to the URL with new bytes queues nothing and drops the old return', async () => {
    await replace(NEW, 'DRHP');
    expect(await status()).toBe('COMPLETED');
    expect(await proofs()).toEqual([]);
  });

  it('a copy with other bytes still vouches for its own figures', async () => {
    await copy('c'.repeat(64));
    await receipt(COPY, ROE);
    await replace(NEW);
    expect(await proofs()).toEqual(['roe=3.46']);
  });

  it('a corrected copy at a new address, unread or failed, leaves the older figure (OD-30, OD-66, OD-90)', async () => {
    await db.execute(sql`
      INSERT INTO documents (ipo_id, type, title, url, sha256, filing_date, extraction_status, sequence_number)
      VALUES (${IPO}::uuid, 'RHP', 'corrected', ${URL_A + '?v2'}, ${NEW}, '2026-12-29', 'PENDING', 2)`);
    expect(await proofs()).toEqual(['roe=3.46', 'ronw=3.35']);
    await db.execute(sql`UPDATE documents SET extraction_status = 'FAILED' WHERE url = ${URL_A + '?v2'}`);
    expect(await proofs()).toEqual(['roe=3.46', 'ronw=3.35']);
  });

  it('a whole read that saved but ended FAILED keeps only the returns it printed', async () => {
    await write({ status: 'FAILED', error: 'REREAD_CLEAR_FAILED: x', savedRead: {
      whole: true,
      receiptFields: [{ tableName: 'financial_statements', ...ROE }],
      refusedReceipts: [],
    } });
    expect(await proofs()).toEqual(['roe=3.46']);
  });

  it('a read stopped before every page removes only the return it refused', async () => {
    await write({ status: 'FAILED', error: 'INCOMPLETE_PAGES: x', savedRead: {
      whole: false,
      receiptFields: [],
      refusedReceipts: [{ tableName: 'financial_statements', rowKey: '2026:RESTATED', fieldName: 'roe' }],
    } });
    expect(await proofs()).toEqual(['ronw=3.35']);
  });
});
