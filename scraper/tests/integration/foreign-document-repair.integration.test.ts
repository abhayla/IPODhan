// implements: OD-177 repair (class document-of-another-ipo-read-onto-this-ipo). The REAL repair
// (foreign-document-repair.ts) on ipodhan_test through scraper/tests/test-utils/db.ts. Values are the
// staging case read 2026-12-13 IST: Kanohar (601-632, lot 23) carrying Glass Wall's 172-182 / lot 82.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { findForeignDocuments, findSharedBytesPairs, repairForeignDocument } from '../../src/services/foreign-document-repair.js';

const RUN = Boolean(process.env.DATABASE_URL || process.env.TEST_DB_NAME);
const KANOHAR = '00000000-0000-4000-8000-000000177001';
const GLASS = '00000000-0000-4000-8000-000000177002';
const FOREIGN_AD = '00000000-0000-4000-8000-0000001770d1';
const OWN_RHP = '00000000-0000-4000-8000-0000001770d2';
const KANOHAR_CIN = 'U31909UP1972PLC003635';
const GLASS_CIN = 'U74999MH2010PLC207187';

describe.skipIf(!RUN)('OD-177 repair of a row written from another IPO document (ipodhan_test)', () => {
  let db: any;
  const q = async (text: ReturnType<typeof sql>) => ((await db.execute(text)) as { rows: any[] }).rows;

  async function wipe() {
    for (const id of [KANOHAR, GLASS]) {
      for (const t of ['ipo_field_plan', 'field_extraction_failures', 'field_sources', 'field_sources_retired', 'field_protection_metadata', 'ipo_details', 'documents']) {
        await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE ipo_id = ${id}::uuid`);
      }
      await db.execute(sql`DELETE FROM ipos WHERE id = ${id}::uuid`);
    }
  }
  async function wrote(table: 'ipos' | 'ipo_details', column: string, sqlColumn: string, documentId: string, source = 'DRHP', state = 'SUPPLIED') {
    await db.execute(sql`
      INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, data_lineage, updated_by)
      VALUES (${KANOHAR}::uuid, ${table}, '', ${column}, ${source}, 100, ${JSON.stringify({ method: 'FILING_EXTRACTION', docType: 'PRICE_BAND_AD', documentId })}::jsonb, 'FILING_PERSISTER')`);
    await db.execute(sql`
      INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, rank1_source, rank2_source, state, manifest_version, chosen_source, chosen_rank, chosen_document_id)
      VALUES (${KANOHAR}::uuid, ${table}, '', ${sqlColumn}, 'DOC', 'CHITTORGARH', ${state}::field_plan_state, 2, 'DOC', 1, ${documentId}::uuid)`);
  }
  const kanohar = async () => (await q(sql`SELECT price_range_min, price_range_max, lot_size, face_value, cin FROM ipos WHERE id = ${KANOHAR}::uuid`))[0];
  const plan = async (field: string) => (await q(sql`SELECT state, cause FROM ipo_field_plan WHERE ipo_id = ${KANOHAR}::uuid AND field_name = ${field}`))[0];

  beforeAll(async () => {
    db = await getTestDb();
    const cur = (await q(sql`SELECT current_database() AS d`))[0].d;
    if (cur !== 'ipodhan_test') throw new Error(`refusing ${cur}`);
  });
  afterAll(async () => {
    if (db) await wipe();
    await cleanupTestDb();
  });
  beforeEach(async () => {
    await wipe();
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, segment, offering_type, status, sector, price_range_min, price_range_max, lot_size, face_value, cin, open_date)
      VALUES (${KANOHAR}::uuid, 'Zzq177 Kanohar Testco Limited', 'zzq177-kanohar-testco', 'MAINBOARD', 'IPO', 'LISTED', 'Technology', 172, 182, 82, 2, ${KANOHAR_CIN}, '2026-09-08'),
             (${GLASS}::uuid, 'Zzq177 Glass Wall Testco Limited', 'zzq177-glass-wall-testco', 'MAINBOARD', 'IPO', 'LISTED', 'Technology', 172, 182, 82, 2, ${GLASS_CIN}, '2026-09-08')`);
    await db.execute(sql`
      INSERT INTO documents (id, ipo_id, type, title, url, extraction_status, sha256)
      VALUES (${FOREIGN_AD}::uuid, ${KANOHAR}::uuid, 'PRICE_BAND_AD', 'Price Band Advertisement', 'https://example.invalid/ad.zip', 'COMPLETED', ${'a'.repeat(64)}),
             (${OWN_RHP}::uuid, ${KANOHAR}::uuid, 'RHP', 'Own RHP', 'https://example.invalid/rhp.pdf', 'COMPLETED', ${'b'.repeat(64)})`);
    await db.execute(sql`
      INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value)
      VALUES (${FOREIGN_AD}::uuid, 'ipos', '', 'cin', ${GLASS_CIN}), (${FOREIGN_AD}::uuid, 'ipos', '', 'priceRangeMax', '182'),
             (${FOREIGN_AD}::uuid, 'ipos', '', 'lotSize', '82'), (${OWN_RHP}::uuid, 'ipos', '', 'cin', ${KANOHAR_CIN}),
             (${OWN_RHP}::uuid, 'ipos', '', 'faceValue', '2')`);
    await wrote('ipos', 'priceRangeMin', 'price_range_min', FOREIGN_AD);
    await wrote('ipos', 'priceRangeMax', 'price_range_max', FOREIGN_AD);
    await wrote('ipos', 'lotSize', 'lot_size', FOREIGN_AD);
    await wrote('ipos', 'faceValue', 'face_value', OWN_RHP);
  });

  it('finds the Glass Wall advert on Kanohar and nothing else', async () => {
    const found = (await findForeignDocuments(db)).filter((d) => [KANOHAR, GLASS].includes(d.ipo.id));
    expect(found.map((d) => [d.documentId, d.ipo.id, d.owner.id, d.owner.cin])).toEqual([[FOREIGN_AD, KANOHAR, GLASS, GLASS_CIN]]);
  });

  it('dry run names what it would clear and writes nothing', async () => {
    const [doc] = (await findForeignDocuments(db)).filter((d) => d.ipo.id === KANOHAR);
    const r = await repairForeignDocument(db, doc, { apply: false });
    expect(r.cleared.sort()).toEqual(['ipos.lotSize', 'ipos.priceRangeMax', 'ipos.priceRangeMin']);
    expect(r.receiptsDeleted).toBe(3);
    expect(await kanohar()).toMatchObject({ price_range_min: 172, price_range_max: 182, lot_size: 82 });
    expect((await q(sql`SELECT is_active FROM documents WHERE id = ${FOREIGN_AD}::uuid`))[0].is_active).toBe(true);
    expect((await q(sql`SELECT count(*)::int AS n FROM document_field_receipts WHERE document_id = ${FOREIGN_AD}::uuid`))[0].n).toBe(3);
  });

  it('apply clears only what the foreign document wrote, records why, reopens the plan, drops receipts and the document', async () => {
    const [doc] = (await findForeignDocuments(db)).filter((d) => d.ipo.id === KANOHAR);
    const r = await repairForeignDocument(db, doc, { apply: true });
    expect(r.cleared.sort()).toEqual(['ipos.lotSize', 'ipos.priceRangeMax', 'ipos.priceRangeMin']);
    expect(r.reopenedPlanRows).toBe(3);

    const row = await kanohar();
    expect([row.price_range_min, row.price_range_max, row.lot_size]).toEqual([null, null, null]);
    expect(Number(row.face_value)).toBe(2); // written by Kanohar's own RHP: untouched
    expect(row.cin).toBe(KANOHAR_CIN);

    expect((await plan('lot_size')).state).toBe('PENDING');
    expect((await plan('lot_size')).cause).toContain(GLASS_CIN);
    expect((await plan('face_value')).state).toBe('SUPPLIED');

    const failures = await q(sql`SELECT field_name, rule_id, extracted_value, document_id FROM field_extraction_failures WHERE ipo_id = ${KANOHAR}::uuid ORDER BY field_name`);
    expect(failures.map((f: any) => [f.field_name, f.extracted_value, f.document_id])).toEqual([
      ['lotSize', '82', FOREIGN_AD], ['priceRangeMax', '182', FOREIGN_AD], ['priceRangeMin', '172', FOREIGN_AD],
    ]);
    expect((await q(sql`SELECT count(*)::int AS n FROM field_sources_retired WHERE ipo_id = ${KANOHAR}::uuid`))[0].n).toBe(3);
    expect((await q(sql`SELECT field_name FROM field_sources WHERE ipo_id = ${KANOHAR}::uuid`)).map((x: any) => x.field_name)).toEqual(['faceValue']);
    expect((await q(sql`SELECT is_active FROM documents WHERE id = ${FOREIGN_AD}::uuid`))[0].is_active).toBe(false);
    expect((await q(sql`SELECT is_active FROM documents WHERE id = ${OWN_RHP}::uuid`))[0].is_active).toBe(true);
    expect((await q(sql`SELECT count(*)::int AS n FROM document_field_receipts WHERE document_id = ${FOREIGN_AD}::uuid`))[0].n).toBe(0);
    expect((await q(sql`SELECT count(*)::int AS n FROM document_field_receipts WHERE document_id = ${OWN_RHP}::uuid`))[0].n).toBe(2);

    // Glass Wall's own row is never touched, and a second run finds nothing.
    expect((await q(sql`SELECT price_range_max, lot_size FROM ipos WHERE id = ${GLASS}::uuid`))[0]).toMatchObject({ price_range_max: 182, lot_size: 82 });
    expect((await findForeignDocuments(db)).filter((d) => d.ipo.id === KANOHAR)).toEqual([]);
  });

  it('keeps a value a later source wrote and a value the IPO own document also prints; clears a several-field column; records a derived one', async () => {
    await db.execute(sql`DELETE FROM field_sources WHERE ipo_id = ${KANOHAR}::uuid AND field_name = 'faceValue'`);
    await db.execute(sql`DELETE FROM ipo_field_plan WHERE ipo_id = ${KANOHAR}::uuid AND field_name = 'face_value'`);
    await db.execute(sql`INSERT INTO ipo_details (ipo_id, data_source, allocation_pct, initiation_of_refunds_date) VALUES (${KANOHAR}::uuid, 'DRHP', '{"qib": 50}'::jsonb, '2026-09-12')`);
    await db.execute(sql`UPDATE ipos SET issue_size = 1000 WHERE id = ${KANOHAR}::uuid`);
    await wrote('ipos', 'faceValue', 'face_value', FOREIGN_AD); // first written by the advert; the own RHP prints 2 as well
    await wrote('ipo_details', 'initiationOfRefundsDate', 'initiation_of_refunds_date', FOREIGN_AD, 'CHITTORGARH'); // stale lineage, later source
    await wrote('ipo_details', 'allocationPct', 'allocation_pct', FOREIGN_AD, 'DRHP', 'EXHAUSTED');
    await wrote('ipos', 'issueSize', 'issue_size', FOREIGN_AD);
    const [doc] = (await findForeignDocuments(db)).filter((d) => d.ipo.id === KANOHAR);
    const r = await repairForeignDocument(db, doc, { apply: true });
    expect(r.ownDocumentAgrees).toEqual(['ipos.faceValue']);
    expect(r.laterSource).toEqual(['ipo_details.initiationOfRefundsDate']);
    expect(r.notClearable).toEqual(['ipos.issueSize']);
    expect(r.cleared).toContain('ipo_details.allocationPct');
    expect(Number((await kanohar()).face_value)).toBe(2);
    const d = (await q(sql`SELECT allocation_pct, initiation_of_refunds_date FROM ipo_details WHERE ipo_id = ${KANOHAR}::uuid`))[0];
    expect(d.allocation_pct).toBeNull();
    expect(d.initiation_of_refunds_date).not.toBeNull();
    expect((await plan('allocation_pct')).state).toBe('PENDING'); // was EXHAUSTED: an empty column is asked again
    expect((await plan('initiation_of_refunds_date')).state).toBe('SUPPLIED');
    expect((await q(sql`SELECT issue_size FROM ipos WHERE id = ${KANOHAR}::uuid`))[0].issue_size).not.toBeNull();
    const residue = await q(sql`SELECT cause FROM field_extraction_failures WHERE ipo_id = ${KANOHAR}::uuid AND field_name = 'issueSize'`);
    expect(residue[0].cause).toContain('NOT cleared');
    expect((await q(sql`SELECT field_name FROM field_sources WHERE ipo_id = ${KANOHAR}::uuid ORDER BY field_name`)).map((x: any) => x.field_name)).toEqual(['faceValue', 'initiationOfRefundsDate', 'issueSize']);
  });

  it('keeps a several-field value the IPO own document prints, whatever the JSON spacing and key order', async () => {
    await db.execute(sql`INSERT INTO ipo_details (ipo_id, data_source, allocation_pct) VALUES (${KANOHAR}::uuid, 'DRHP', '{"qib": 50, "nii": 15, "retail": 35}'::jsonb)`);
    await db.execute(sql`
      INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value)
      VALUES (${OWN_RHP}::uuid, 'ipo_details', '', 'allocationPct', '{"nii":15,"qib":50,"retail":35}')`);
    await wrote('ipo_details', 'allocationPct', 'allocation_pct', FOREIGN_AD);
    const [doc] = (await findForeignDocuments(db)).filter((d) => d.ipo.id === KANOHAR);
    const r = await repairForeignDocument(db, doc, { apply: true });
    expect(r.ownDocumentAgrees).toEqual(['ipo_details.allocationPct']);
    expect((await q(sql`SELECT allocation_pct FROM ipo_details WHERE ipo_id = ${KANOHAR}::uuid`))[0].allocation_pct).toEqual({ qib: 50, nii: 15, retail: 35 });
  });

  it('keeps an admin-held value', async () => {
    await db.execute(sql`
      INSERT INTO field_protection_metadata (table_name, field_name, ipo_id, is_protected)
      VALUES ('ipos', 'lotSize', ${KANOHAR}::uuid, true)`);
    const [doc] = (await findForeignDocuments(db)).filter((d) => d.ipo.id === KANOHAR);
    const r = await repairForeignDocument(db, doc, { apply: true });
    expect(r.held).toEqual(['ipos.lotSize']);
    expect((await kanohar()).lot_size).toBe(82);
    expect((await kanohar()).price_range_max).toBeNull();
  });
});

// implements: OD-177 / OD-196, shared-bytes leg (row E-fl-otherdoc): the same bytes active on two IPOs, no CIN receipt.
describe.skipIf(!RUN)('OD-177 repair, shared-bytes leg (ipodhan_test)', () => {
  let db: any;
  const q = async (text: ReturnType<typeof sql>) => ((await db.execute(text)) as { rows: any[] }).rows;
  const AD_ON_KANOHAR = '00000000-0000-4000-8000-0000001770e1';
  const SAME_BYTES_ON_GLASS = '00000000-0000-4000-8000-0000001770e2';
  const SHA = 'c'.repeat(64);

  async function wipe() {
    for (const id of [KANOHAR, GLASS]) {
      for (const t of ['ipo_field_plan', 'field_extraction_failures', 'field_sources', 'field_sources_retired', 'field_protection_metadata', 'ipo_details', 'documents']) {
        await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE ipo_id = ${id}::uuid`);
      }
      await db.execute(sql`DELETE FROM ipos WHERE id = ${id}::uuid`);
    }
  }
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
      INSERT INTO ipos (id, company_name, slug, segment, offering_type, status, sector, price_range_min, price_range_max, lot_size, face_value, cin, open_date)
      VALUES (${KANOHAR}::uuid, 'Zzq177 Kanohar Testco Limited', 'zzq177-kanohar-testco', 'MAINBOARD', 'IPO', 'LISTED', 'Technology', 172, 182, 82, 2, ${KANOHAR_CIN}, '2026-09-08'),
             (${GLASS}::uuid, 'Zzq177 Glass Wall Testco Limited', 'zzq177-glass-wall-testco', 'MAINBOARD', 'IPO', 'LISTED', 'Technology', 601, 632, 23, 2, ${GLASS_CIN}, '2026-09-08')`);
    await db.execute(sql`
      INSERT INTO documents (id, ipo_id, type, title, url, extraction_status, sha256)
      VALUES (${AD_ON_KANOHAR}::uuid, ${KANOHAR}::uuid, 'PRICE_BAND_AD', 'Price Band Advertisement', 'https://example.invalid/bse-ad.zip', 'COMPLETED', ${SHA}),
             (${SAME_BYTES_ON_GLASS}::uuid, ${GLASS}::uuid, 'PRICE_BAND_AD', 'Ratios', 'https://example.invalid/nse-ratios.zip', 'PENDING', ${SHA})`);
  });

  it('finds the copy on the IPO the cover does not name, from the other copy\'s stored pages', async () => {
    await db.execute(sql`INSERT INTO document_pages (document_id, page_number, text) VALUES (${SAME_BYTES_ON_GLASS}::uuid, 1, 'Zzq177 Glass Wall Testco Limited Price Band Advertisement')`);
    const found = (await findForeignDocuments(db)).filter((d) => [KANOHAR, GLASS].includes(d.ipo.id));
    expect(found.map((d) => [d.documentId, d.leg, d.owner.id])).toEqual([[AD_ON_KANOHAR, 'sha256', GLASS]]);
    const pairs = (await findSharedBytesPairs(db)).filter((p) => [KANOHAR, GLASS].includes(p.ipo.id));
    expect(pairs.map((p) => [p.documentId, p.verdict.verdict, p.coverFrom]).sort()).toEqual(
      [[AD_ON_KANOHAR, 'FOREIGN', 'other copy'], [SAME_BYTES_ON_GLASS, 'UNDECIDED', 'this copy']].sort()
    );
  });

  it('finds nothing and never repairs when no copy has stored pages', async () => {
    expect((await findForeignDocuments(db)).filter((d) => [KANOHAR, GLASS].includes(d.ipo.id))).toEqual([]);
    const pairs = (await findSharedBytesPairs(db)).filter((p) => [KANOHAR, GLASS].includes(p.ipo.id));
    expect(pairs.map((p) => [p.verdict.verdict, p.coverFrom])).toEqual([['UNDECIDED', 'none'], ['UNDECIDED', 'none']]);
  });

  it('apply deactivates only the foreign copy and a second run finds nothing', async () => {
    await db.execute(sql`INSERT INTO document_pages (document_id, page_number, text) VALUES (${AD_ON_KANOHAR}::uuid, 1, 'Zzq177 Glass Wall Testco Limited Price Band Advertisement')`);
    const [doc] = (await findForeignDocuments(db)).filter((d) => d.ipo.id === KANOHAR);
    const r = await repairForeignDocument(db, doc, { apply: true });
    expect(r.deactivated).toBe(true);
    expect((await q(sql`SELECT is_active FROM documents WHERE id = ${AD_ON_KANOHAR}::uuid`))[0].is_active).toBe(false);
    expect((await q(sql`SELECT is_active FROM documents WHERE id = ${SAME_BYTES_ON_GLASS}::uuid`))[0].is_active).toBe(true);
    expect((await findForeignDocuments(db)).filter((d) => [KANOHAR, GLASS].includes(d.ipo.id))).toEqual([]);
  });
});
