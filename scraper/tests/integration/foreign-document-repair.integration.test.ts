// implements: OD-177 repair (class document-of-another-ipo-read-onto-this-ipo). The REAL repair
// (foreign-document-repair.ts) on ipodhan_test through scraper/tests/test-utils/db.ts. Values are the
// staging case read 2026-12-13 IST: Kanohar (601-632, lot 23) carrying Glass Wall's 172-182 / lot 82.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { findForeignDocuments, findSharedBytesPairs, repairForeignDocument } from '../../src/services/foreign-document-repair.js';
import { runForeignDocumentJob } from '../../src/scheduler/jobs/foreign-document-job.js';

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

// W11-01 (requirement 11.3): the daily step (foreign-document-job.ts) over this repair, one planted document per IPO type.
{
const NOW = new Date('2026-12-30T06:00:00Z');
const id = (n: string) => `00000000-0000-4000-8000-00000011${n}`;
const OTHER = id('0099');
const OTHER_CIN = 'U74999MH2010PLC207187';
const TYPES = [
  { key: 'mainboard', ipo: id('0001'), ad: id('1001'), own: id('2001'), segment: 'MAINBOARD', exchanges: '["NSE","BSE"]', cin: 'U31909UP1972PLC003635' },
  { key: 'nse-sme', ipo: id('0002'), ad: id('1002'), own: id('2002'), segment: 'SME', exchanges: '["NSE"]', cin: 'U24100GJ2011PLC065001' },
  { key: 'bse-sme', ipo: id('0003'), ad: id('1003'), own: id('2003'), segment: 'SME', exchanges: '["BSE"]', cin: 'U15400DL2014PLC270002' },
] as const;
const ALL_IPOS = [...TYPES.map((t) => t.ipo), OTHER];

describe.skipIf(!RUN)('W11-01 daily clearing of another company\'s document (ipodhan_test)', () => {
  let db: any;
  const q = async (text: ReturnType<typeof sql>) => ((await db.execute(text)) as { rows: any[] }).rows;
  const notify = vi.fn();
  const invalidate = vi.fn(async () => undefined);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const run = (apply = true) => runForeignDocumentJob({ db, apply, now: NOW, notify, invalidate, logger });
  const row = async (ipo: string) => (await q(sql`SELECT price_range_max, lot_size, face_value FROM ipos WHERE id = ${ipo}::uuid`))[0];
  const active = async (doc: string) => (await q(sql`SELECT is_active FROM documents WHERE id = ${doc}::uuid`))[0].is_active;
  const planStates = async (ipo: string) => (await q(sql`SELECT field_name, state FROM ipo_field_plan WHERE ipo_id = ${ipo}::uuid ORDER BY field_name`));
  const page = (doc: string, n: number, text: string) =>
    db.execute(sql`INSERT INTO document_pages (document_id, page_number, text) VALUES (${doc}::uuid, ${n}, ${text})`);

  async function wipe() {
    for (const ipo of ALL_IPOS) {
      for (const t of ['ipo_field_plan', 'field_extraction_failures', 'field_sources', 'field_sources_retired', 'field_protection_metadata', 'documents']) {
        await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE ipo_id = ${ipo}::uuid`);
      }
      await db.execute(sql`DELETE FROM ipos WHERE id = ${ipo}::uuid`);
    }
  }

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
    vi.clearAllMocks();
    await wipe();
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, segment, offering_type, status, sector, cin, open_date, close_date)
      VALUES (${OTHER}::uuid, 'Zzq11 Glass Wall Testco Limited', 'zzq11-glass-wall', 'MAINBOARD', 'IPO', 'OPEN', 'Technology', ${OTHER_CIN}, '2026-12-29', '2026-12-31')`);
    for (const t of TYPES) {
      await db.execute(sql`
        INSERT INTO ipos (id, company_name, slug, segment, offering_type, status, sector, price_range_max, lot_size, face_value, cin, open_date, close_date, listing_exchanges)
        VALUES (${t.ipo}::uuid, ${`Zzq11 ${t.key} Testco Limited`}, ${`zzq11-${t.key}`}, ${t.segment}, 'IPO', 'OPEN', 'Technology', 182, 82, 10, ${t.cin}, '2026-12-29', '2026-12-31', ${t.exchanges}::jsonb)`);
      await db.execute(sql`
        INSERT INTO documents (id, ipo_id, type, title, url, extraction_status, sha256)
        VALUES (${t.ad}::uuid, ${t.ipo}::uuid, 'PRICE_BAND_AD', 'Price Band Advertisement', ${`https://example.invalid/${t.key}-ad.zip`}, 'COMPLETED', ${`${t.key}-ad`.padEnd(64, '0')}),
               (${t.own}::uuid, ${t.ipo}::uuid, 'RHP', 'Own RHP', ${`https://example.invalid/${t.key}-rhp.pdf`}, 'COMPLETED', ${`${t.key}-rhp`.padEnd(64, '0')})`);
      await db.execute(sql`
        INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value)
        VALUES (${t.ad}::uuid, 'ipos', '', 'cin', ${OTHER_CIN}), (${t.ad}::uuid, 'ipos', '', 'lotSize', '82'),
               (${t.own}::uuid, 'ipos', '', 'faceValue', '10')`);
      await page(t.ad, 1, `Glass Wall price band advertisement CIN: ${OTHER_CIN}`);
      for (const [column, sqlColumn] of [['priceRangeMax', 'price_range_max'], ['lotSize', 'lot_size']]) {
        await db.execute(sql`
          INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, data_lineage, updated_by)
          VALUES (${t.ipo}::uuid, 'ipos', '', ${column}, 'DRHP', 100, ${JSON.stringify({ documentId: t.ad })}::jsonb, 'FILING_PERSISTER')`);
        await db.execute(sql`
          INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, rank1_source, rank2_source, state, manifest_version, chosen_source, chosen_rank, chosen_document_id)
          VALUES (${t.ipo}::uuid, 'ipos', '', ${sqlColumn}, 'DOC', 'CHITTORGARH', 'SUPPLIED', 2, 'DOC', 1, ${t.ad}::uuid)`);
      }
    }
  });

  it('clears the planted document for each IPO type, reopens the plan row and sends one notice each', async () => {
    const summary = await run();
    expect(summary.failed).toEqual([]);
    for (const t of TYPES) {
      expect(await row(t.ipo)).toMatchObject({ price_range_max: null, lot_size: null, face_value: 10 });
      expect(await active(t.ad)).toBe(false);
      expect(await active(t.own)).toBe(true);
      expect(await planStates(t.ipo)).toEqual([
        { field_name: 'lot_size', state: 'PENDING' },
        { field_name: 'price_range_max', state: 'PENDING' },
      ]);
    }
    const keys = notify.mock.calls.map((c) => c[2]).filter((k) => TYPES.some((t) => String(k).includes(t.ad)));
    expect(keys.sort()).toEqual(TYPES.map((t) => `foreign-document:${t.ad}`).sort());
    expect((invalidate.mock.calls[0] as unknown as [string[]])[0]).toEqual(expect.arrayContaining(TYPES.map((t) => `zzq11-${t.key}`)));
  });

  it('a second run changes nothing and sends nothing', async () => {
    await run();
    vi.clearAllMocks();
    const summary = await run();
    expect(summary.cleared).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('switch off: lists what it would clear and writes nothing', async () => {
    const summary = await run(false);
    expect(summary.cleared.flatMap((r) => r.cleared)).toEqual(expect.arrayContaining(['ipos.lotSize', 'ipos.priceRangeMax']));
    for (const t of TYPES) {
      expect(await row(t.ipo)).toMatchObject({ price_range_max: 182, lot_size: 82 });
      expect(await active(t.ad)).toBe(true);
    }
    expect(notify).not.toHaveBeenCalled();
  });

  it("keeps the IPO's own newspaper page that also advertises another IPO (own CIN printed, badly read)", async () => {
    const [t] = TYPES;
    await page(t.ad, 2, 'issuer CIN: U3l9O9 UP1972 PLC0O3635');
    const summary = await run();
    expect(await row(t.ipo)).toMatchObject({ price_range_max: 182, lot_size: 82 });
    expect(await active(t.ad)).toBe(true);
    expect(summary.listed).toContainEqual({ documentId: t.ad, slug: `zzq11-${t.key}`, reason: "the document also prints this IPO's own CIN" });
  });

  it('keeps a document with no stored page text, and one on an IPO with no stored CIN', async () => {
    const [a, b] = TYPES;
    await db.execute(sql`DELETE FROM document_pages WHERE document_id = ${a.ad}::uuid`);
    await db.execute(sql`UPDATE ipos SET cin = NULL WHERE id = ${b.ipo}::uuid`);
    await run();
    expect(await row(a.ipo)).toMatchObject({ lot_size: 82 });
    expect(await row(b.ipo)).toMatchObject({ lot_size: 82 });
  });

  it('keeps an admin-held value and clears the rest', async () => {
    const [t] = TYPES;
    await db.execute(sql`
      INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected) VALUES (${t.ipo}::uuid, 'ipos', 'lotSize', true)`);
    await run();
    expect(await row(t.ipo)).toMatchObject({ price_range_max: null, lot_size: 82 });
  });

  it('touches only open, upcoming and closed-within-7-days IPOs (D177)', async () => {
    const [a, b, c] = TYPES;
    await db.execute(sql`UPDATE ipos SET status = 'LISTED', close_date = '2026-12-22' WHERE id = ${a.ipo}::uuid`);
    await db.execute(sql`UPDATE ipos SET status = 'CLOSED', close_date = '2026-12-23', open_date = '2026-12-19' WHERE id = ${b.ipo}::uuid`);
    await db.execute(sql`UPDATE ipos SET status = 'UPCOMING', close_date = NULL WHERE id = ${c.ipo}::uuid`);
    await run();
    expect(await row(a.ipo)).toMatchObject({ lot_size: 82 });
    expect(await row(b.ipo)).toMatchObject({ lot_size: null });
    expect(await row(c.ipo)).toMatchObject({ lot_size: null });
  });
});
}
