// D52 / OD-262: the clearing repair on ipodhan_test. Values and columns are the classes counted on staging on
// 23 Dec 2026 (financial_data ratios, ipos description) beside values the repair must leave alone.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { clearChittorgarhDocumentOnly } from '../../src/services/document-only-clear.js';
import { EXTRACTOR_VERSION } from '../../src/services/extractor-version-floors.js';

const RUN = Boolean(process.env.DATABASE_URL || process.env.TEST_DB_NAME);
const A = '00000000-0000-4000-8000-000000052001';

describe.skipIf(!RUN)('D52 clearing repair (ipodhan_test)', () => {
  let db: any;
  const q = async (text: ReturnType<typeof sql>) => ((await db.execute(text)) as { rows: any[] }).rows;
  async function wipe() {
    for (const t of ['ipo_field_plan', 'field_sources', 'field_sources_retired', 'data_conflicts', 'financial_data', 'ipo_details', 'document_fetch_state', 'documents']) {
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

  const DOC = '00000000-0000-4000-8000-000000052101';
  /** A completed RHP read by the current extractor, with what it printed. */
  async function rhp(printed: Array<[string, string, string]>, active = true) {
    await db.execute(sql`
      INSERT INTO documents (id, ipo_id, type, title, url, extraction_status, is_active, filing_date)
      VALUES (${DOC}::uuid, ${A}::uuid, 'RHP', 'RHP', 'https://example.test/rhp.pdf', 'COMPLETED', ${active}, '2026-12-01')`);
    await db.execute(sql`
      INSERT INTO document_fetch_state (ipo_id, doc_type, document_id, extractor_version)
      VALUES (${A}::uuid, 'RHP', ${DOC}::uuid, ${EXTRACTOR_VERSION})`);
    for (const [table, field, value] of printed) {
      await db.execute(sql`
        INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value, source_text)
        VALUES (${DOC}::uuid, ${table}, '', ${field}, ${value}, 'TEXT')`);
    }
  }
  async function wipeDocuments() {
    await db.execute(sql`DELETE FROM document_fetch_state WHERE ipo_id = ${A}::uuid`);
    await db.execute(sql`DELETE FROM documents WHERE ipo_id = ${A}::uuid`);
  }
  const planRow = (table: string, column: string) =>
    db.execute(sql`INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, manifest_version) VALUES (${A}::uuid, ${table}, '', ${column}, 1)`);
  const outcome = (r: Awaited<ReturnType<typeof clearChittorgarhDocumentOnly>>, field: string) =>
    r.outcomes.find((o) => o.field === field);

  it('keeps a value a document also printed, comparing numbers by value', async () => {
    await rhp([['financial_data', 'roe', '14.2'], ['ipos', 'companyDescription', 'Text copied from a website.']]);
    const r = await clearChittorgarhDocumentOnly(db, { apply: true, ipoIds: [A] });
    expect(r.failed).toEqual([]);
    expect(r.cleared).toEqual({});
    expect(r.kept).toEqual(['zzq052-testco:financial_data.roe (RHP)', 'zzq052-testco:ipos.companyDescription (RHP)']);
    const after = await values();
    expect([after.d, Number(after.roe)]).toEqual(['Text copied from a website.', 14.2]);
    expect(await chittorgarhRows()).toEqual(['companyDescription', 'lotSize', 'roe']);
  });

  it('does not count a receipt of an inactive document, or one with a different value', async () => {
    await rhp([['financial_data', 'roe', '14.2']], false);
    const r = await clearChittorgarhDocumentOnly(db, { apply: false, ipoIds: [A] });
    expect(r.cleared['financial_data.roe']).toBe(1);
    expect(r.kept).toEqual([]);
  });

  it('keeps a value recorded as a document witness', async () => {
    await db.execute(sql`
      UPDATE field_sources SET witnesses = ${JSON.stringify([{ source: 'DRHP', value: 14.2, at: '2026-12-01' }])}::jsonb
       WHERE ipo_id = ${A}::uuid AND field_name = 'roe'`);
    const r = await clearChittorgarhDocumentOnly(db, { apply: false, ipoIds: [A] });
    expect(r.kept).toEqual(['zzq052-testco:financial_data.roe (document witness)']);
  });

  it('keeps a value recorded as a document witness in the walk\'s own shape (source DOC)', async () => {
    await db.execute(sql`
      UPDATE field_sources SET witnesses = ${JSON.stringify([{ source: 'DOC', value: '14.20', at: '2026-12-01' }])}::jsonb
       WHERE ipo_id = ${A}::uuid AND field_name = 'roe'`);
    const r = await clearChittorgarhDocumentOnly(db, { apply: false, ipoIds: [A] });
    expect(r.kept).toEqual(['zzq052-testco:financial_data.roe (document witness)']);
  });

  it('says which cleared values a document refills and which go blank, with the reason', async () => {
    await rhp([['ipos', 'companyDescription', 'The company makes pumps.']]);
    await planRow('ipos', 'company_description');
    const r = await clearChittorgarhDocumentOnly(db, { apply: false, ipoIds: [A] });
    expect(outcome(r, 'ipos.companyDescription')).toMatchObject({ slug: 'zzq052-testco', status: 'OPEN', refill: true, detail: 'RHP' });
    expect(outcome(r, 'financial_data.roe')).toMatchObject({ refill: false, detail: 'the filing reader never writes this column' });
  });

  it('a value with no document receipt goes blank; so does one with no plan row', async () => {
    let r = await clearChittorgarhDocumentOnly(db, { apply: false, ipoIds: [A] });
    expect(outcome(r, 'ipos.companyDescription')).toMatchObject({ refill: false, detail: 'no document has been read' });
    await rhp([]);
    r = await clearChittorgarhDocumentOnly(db, { apply: false, ipoIds: [A] });
    expect(outcome(r, 'ipos.companyDescription')).toMatchObject({ refill: false, detail: 'unknown: the documents were read before their values were recorded' });
    await wipeDocuments();
    await rhp([['ipos', 'cin', 'U1']]);
    r = await clearChittorgarhDocumentOnly(db, { apply: false, ipoIds: [A] });
    expect(outcome(r, 'ipos.companyDescription')).toMatchObject({ refill: false, detail: 'no document printed it' });
    await wipeDocuments();
    await rhp([['ipos', 'companyDescription', 'The company makes pumps.']]);
    r = await clearChittorgarhDocumentOnly(db, { apply: false, ipoIds: [A] });
    expect(outcome(r, 'ipos.companyDescription')).toMatchObject({ refill: false, detail: 'no plan row, so nothing asks the document again' });
  });

  it('a scraper-locked IPO keeps its child-table values too', async () => {
    await db.execute(sql`UPDATE ipos SET scraper_locked = true WHERE id = ${A}::uuid`);
    const r = await clearChittorgarhDocumentOnly(db, { apply: true, ipoIds: [A] });
    expect(r.cleared).toEqual({});
    expect(r.held).toEqual(['zzq052-testco:financial_data.roe', 'zzq052-testco:ipos.companyDescription']);
    expect(Number((await values()).roe)).toBe(14.2);
  });

  it('a rolled-back IPO adds nothing to the totals', async () => {
    await planRow('financial_data', 'roe');
    await db.execute(sql`UPDATE ipo_field_plan SET state = 'SUPPLIED' WHERE ipo_id = ${A}::uuid`);
    let deletes = 0;
    const failing = {
      execute: (q: any) => db.execute(q),
      transaction: (fn: any) =>
        db.transaction(async (tx: any) => {
          await fn(tx);
          deletes += 1;
          throw new Error('commit refused');
        }),
    };
    const r = await clearChittorgarhDocumentOnly(failing as never, { apply: true, ipoIds: [A] });
    expect(deletes).toBe(1);
    expect(r.failed).toHaveLength(1);
    expect([r.cleared, r.ipos, r.reopenedPlanRows, r.outcomes]).toEqual([{}, {}, 0, []]);
  });
});
