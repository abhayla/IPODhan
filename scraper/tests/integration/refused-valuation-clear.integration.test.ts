// E-refused-valuation-keeps-stored, G11-W4 and W5, on ipodhan_test.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { clearRefusedValuation } from '../../src/services/refused-valuation-clear.js';
import { clearReceiptProofs, dropRefusedReceipts } from '../../src/services/filing-auto-persist.js';
import { clearDraftValuesFinalRefused } from '../../src/services/final-refusal-clear.js';

const RUN = Boolean(process.env.DATABASE_URL || process.env.TEST_DB_NAME);
const IPO = '00000000-0000-4000-8000-000000064001';
const DRHP = '00000000-0000-4000-8000-000000064101';
const RHP = '00000000-0000-4000-8000-000000064102';
const RHP2 = '00000000-0000-4000-8000-000000064103';
const PRO = '00000000-0000-4000-8000-000000064104';
const AD = '00000000-0000-4000-8000-000000064105';

const COLUMNS = [
  'priceFloor', 'priceCap', 'sharesAtFloor', 'sharesAtCap', 'freshSharesAtFloor', 'freshSharesAtCap', 'ofsShares', 'totalSharesAtFloor',
  'totalSharesAtCap', 'mcapAtFloor', 'mcapAtCap', 'peAtFloor', 'peAtCap', 'ronwWeighted3y', 'faceValueMultipleFloor', 'faceValueMultipleCap',
];
const snake = (c: string) => c.replace(/[A-Z]|3y/g, (m) => (m === '3y' ? '_3y' : `_${m.toLowerCase()}`));

describe.skipIf(!RUN)('refused valuation figures and shared receipts (ipodhan_test)', () => {
  let db: any;
  const q = async (text: ReturnType<typeof sql>) => ((await db.execute(text)) as { rows: any[] }).rows;
  const wipe = async () => {
    for (const t of ['ipo_field_plan', 'field_sources', 'field_sources_retired', 'field_extraction_failures', 'field_protection_metadata', 'ipo_valuation', 'financial_data', 'documents']) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE ipo_id = ${IPO}::uuid`);
    }
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
  };
  const addDoc = (id: string, type: string, sha: string, n: number) =>
    db.execute(sql`INSERT INTO documents (id, ipo_id, type, title, url, extraction_status, sequence_number, sha256)
      VALUES (${id}::uuid, ${IPO}::uuid, ${type}, 'zzq064', ${`https://example.test/zzq064-${n}.pdf`}, 'COMPLETED', ${n}, ${sha.repeat(64)})`);
  const receipt = (doc: string, table: string, rowKey: string, field: string, value: string) =>
    db.execute(sql`INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value, quote, page)
      VALUES (${doc}::uuid, ${table}, ${rowKey}, ${field}, ${value}, 'quoted', 3)`);
  const receipts = () =>
    q(sql`SELECT r.document_id, r.table_name, r.field_name, r.value, r.quote FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
           WHERE d.ipo_id = ${IPO}::uuid ORDER BY 1, 2, 3`);
  const pe = async () => (await q(sql`SELECT pe_at_cap FROM ipo_valuation WHERE ipo_id = ${IPO}::uuid AND pricing_event = 'PROSPECTUS'`))[0].pe_at_cap;
  const clearPe = (docType: string, documentId: string, value: unknown = 99) =>
    clearRefusedValuation(db, { ipoId: IPO, documentId, docType, refused: [{ column: 'peAtCap', value }], written: new Set() });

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
    await db.execute(sql`INSERT INTO ipos (id, company_name, slug, segment, offering_type, status)
      VALUES (${IPO}::uuid, 'Zzq064 Testco Limited', 'zzq064-testco', 'SME', 'IPO', 'UPCOMING')`);
    await addDoc(DRHP, 'DRHP', 'a', 1);
    await addDoc(RHP, 'RHP', 'b', 2);
    await addDoc(RHP2, 'RHP', 'c', 3);
    await addDoc(PRO, 'PROSPECTUS', 'd', 4);
    await addDoc(AD, 'PRICE_BAND_AD', 'e', 5);
    await db.execute(sql`INSERT INTO ipo_valuation (ipo_id, pricing_event) VALUES (${IPO}::uuid, 'PROSPECTUS')`);
  });

  it('blanks every figure of the class, with its receipt and quote, and reopens the plan row', async () => {
    for (const c of COLUMNS) {
      await db.execute(sql`UPDATE ipo_valuation SET ${sql.identifier(snake(c))} = 7 WHERE ipo_id = ${IPO}::uuid`);
      await receipt(DRHP, 'ipo_valuation', 'PROSPECTUS', c, '7');
    }
    await db.execute(sql`INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, state, manifest_version)
      VALUES (${IPO}::uuid, 'ipo_valuation', 'PROSPECTUS', 'pe_at_cap', 'SUPPLIED', 2)`);
    const result = await clearRefusedValuation(db, {
      ipoId: IPO, documentId: RHP, docType: 'RHP', refused: COLUMNS.map((column) => ({ column, value: null })), written: new Set(),
    });
    expect(result.cleared).toEqual(COLUMNS.map((c) => `PROSPECTUS.${c}`));
    const [row] = await q(sql`SELECT * FROM ipo_valuation WHERE ipo_id = ${IPO}::uuid`);
    for (const c of COLUMNS) expect(row[snake(c)], c).toBeNull();
    expect(await receipts()).toEqual([]);
    expect((await q(sql`SELECT state::text AS state FROM ipo_field_plan WHERE ipo_id = ${IPO}::uuid`))[0].state).toBe('PENDING');
  });

  const stored = async () => db.execute(sql`UPDATE ipo_valuation SET pe_at_cap = 18.5 WHERE ipo_id = ${IPO}::uuid`);

  it('keeps an admin value, a later document value, a value written by this read and an unrecorded value', async () => {
    await stored();
    expect((await clearPe('RHP', RHP)).kept[0].why).toBe('no record of where the value came from');
    await receipt(PRO, 'ipo_valuation', 'PROSPECTUS', 'peAtCap', '18.5');
    expect((await clearPe('RHP', RHP)).kept[0].why).toBe('another document supplied it');
    expect((await clearPe('DRHP', DRHP, 18.5)).kept[0].why).toBe('a later document printed it');
    expect((await clearRefusedValuation(db, { ipoId: IPO, documentId: RHP, docType: 'RHP', refused: [{ column: 'peAtCap', value: 18.5 }], written: new Set(['PROSPECTUS.peAtCap']) })).cleared).toEqual([]);
    await db.execute(sql`INSERT INTO field_protection_metadata (table_name, field_name, ipo_id, is_protected) VALUES ('ipo_valuation', 'peAtCap', ${IPO}::uuid, true)`);
    expect((await clearPe('RHP', RHP, 18.5)).kept[0].why).toBe('held by an admin');
    expect(Number(await pe())).toBe(18.5);
  });

  it('keeps the refused figure when a later-ranked document printed it (R-PR2166 B5)', async () => {
    for (const later of [AD, PRO]) {
      await db.execute(sql`DELETE FROM document_field_receipts WHERE document_id IN (${AD}::uuid, ${PRO}::uuid)`);
      await stored();
      await receipt(later, 'ipo_valuation', 'PROSPECTUS', 'peAtCap', '18.5');
      const result = await clearPe('RHP', RHP, 18.5);
      expect(result.kept[0].why).toBe('a later document printed it');
      expect(Number(await pe())).toBe(18.5);
      expect((await receipts()).map((r) => r.document_id)).toContain(later);
    }
  });

  it('clears the figure that IS the refused one, and one the row record says a draft wrote', async () => {
    await stored();
    expect((await clearPe('RHP', RHP, 18.5)).cleared).toEqual(['PROSPECTUS.peAtCap']);
    await stored();
    await db.execute(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, data_lineage, updated_by)
      VALUES (${IPO}::uuid, 'ipo_valuation', '', 'PROSPECTUS', 'DRHP', 100, ${JSON.stringify({ docType: 'DRHP', documentId: DRHP })}::jsonb, 'TEST')`);
    expect((await clearPe('RHP', RHP)).cleared).toEqual(['PROSPECTUS.peAtCap']);
    expect(await pe()).toBeNull();
  });

  it('a refusal with no document type leaves a later figure, and a draft figure it did not name (R-PR2166 W6, W11)', async () => {
    await stored();
    await receipt(PRO, 'ipo_valuation', 'PROSPECTUS', 'peAtCap', '18.5');
    const untyped = (value: number) =>
      clearRefusedValuation(db, { ipoId: IPO, documentId: null, docType: '', refused: [{ column: 'peAtCap', value }], written: new Set() });
    expect((await untyped(18.5)).kept[0].why).toBe('a later document printed it');
    await db.execute(sql`DELETE FROM document_field_receipts WHERE document_id = ${PRO}::uuid`);
    await receipt(DRHP, 'ipo_valuation', 'PROSPECTUS', 'peAtCap', '18.5');
    expect((await untyped(99)).kept[0].why).toBe('the refusal names no document type');
    expect(Number(await pe())).toBe(18.5);
    expect((await receipts()).map((r) => r.document_id)).toEqual([DRHP]);
  });

  const KEY = { tableName: 'ipos', rowKey: '', fieldName: 'faceValue' };

  it('W4: a refusal drops the copies holding the same figure, and keeps a copy that read another', async () => {
    await receipt(RHP, 'ipos', '', 'faceValue', '1');
    await receipt(RHP2, 'ipos', '', 'faceValue', '10');
    await dropRefusedReceipts(db, RHP, [KEY]);
    expect((await receipts()).map((r) => [r.document_id, r.value])).toEqual([[RHP2, '10']]);
    await receipt(RHP, 'ipos', '', 'faceValue', '10');
    await dropRefusedReceipts(db, RHP, [KEY]);
    expect(await receipts()).toEqual([]);
  });

  it('W5: reading one copy keeps the other copy quote, unless this read no longer gives that figure', async () => {
    await receipt(RHP, 'ipos', '', 'faceValue', '10');
    await receipt(RHP2, 'ipos', '', 'faceValue', '10');
    await clearReceiptProofs(db, RHP, [KEY]);
    expect((await receipts()).map((r) => r.quote)).toEqual([null, 'quoted']);
    await clearReceiptProofs(db, RHP, []);
    expect((await receipts()).map((r) => r.quote)).toEqual([null, null]);
  });

  it('a final document refusal also clears a draft P/E and market cap in financial_data', async () => {
    await db.execute(sql`INSERT INTO financial_data (ipo_id, pe_ratio, market_cap) VALUES (${IPO}::uuid, 18.5, 450)`);
    for (const field of ['peRatio', 'marketCap']) {
      await db.execute(sql`INSERT INTO field_extraction_failures (ipo_id, table_name, field_name, row_key, rule_id, rank_attempted, cause)
        VALUES (${IPO}::uuid, 'financial_data', ${field}, '', 'DOC_CHECK:x', 'DRHP', 'RHP: refused')`);
      await db.execute(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, data_lineage, updated_by)
        VALUES (${IPO}::uuid, 'financial_data', '', ${field}, 'DRHP', 100, ${JSON.stringify({ docType: 'DRHP', documentId: DRHP })}::jsonb, 'TEST')`);
    }
    const result = await clearDraftValuesFinalRefused(db, { ipoId: IPO, documentId: RHP, written: new Set() });
    expect(result.cleared).toEqual(['financial_data.marketCap', 'financial_data.peRatio']);
  });
});
