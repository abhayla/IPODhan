// implements: OD-222 (amends OD-208). The REAL finder and repair on ipodhan_test for a pair of IPOs sharing one sha256
// whose copies have NO page text (read before 10 Sep 2026). Shape of the prod pair read 16 Dec 2026 (provenance run
// 49656777566): Kanohar holds Glass Wall's description, compliance officer, email and phone from the shared advert.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { findForeignDocuments, findSharedBytesPairs, repairForeignDocument } from '../../src/services/foreign-document-repair.js';

const RUN = Boolean(process.env.DATABASE_URL || process.env.TEST_DB_NAME);
const A = '00000000-0000-4000-8000-000000222001'; // Kanohar-shaped
const B = '00000000-0000-4000-8000-000000222002'; // Glass Wall-shaped
const A_SHARED = '00000000-0000-4000-8000-0000002220a1';
const B_SHARED = '00000000-0000-4000-8000-0000002220b1';
const A_PROSPECTUS = '00000000-0000-4000-8000-0000002220a2';
const B_ADVERT = '00000000-0000-4000-8000-0000002220b2';
const SHA = 'c'.repeat(64);
const DESC = 'We are a facade solutions and fenestration provider in India and across markets in the USA and Australia. Our offerings include curtain wall facades, storefront wall facades, unitized and semi-unitized curtain wall facades and frameless facades.';
const GLASS_TEXT = `Glass Wall Systems Limited price band advertisement. ${DESC.replace(' in India', ' n India')} Compliance Officer place: mumbai sagar lambole compiance@glasswallsystem.com Tel +91 226103 3456`;
const KANOHAR_TEXT = 'Kanohar Electricals prospectus. We manufacture switchgear and cables. Compliance officer Ravi Kumar Sharma, secretary@kanohar.com, +91 11 4000 1234.';

describe.skipIf(!RUN)('OD-222 value evidence for a shared pair with no cover text (ipodhan_test)', () => {
  let db: any;
  const q = async (text: ReturnType<typeof sql>) => ((await db.execute(text)) as { rows: any[] }).rows;
  async function wipe() {
    for (const id of [A, B]) {
      for (const t of ['ipo_field_plan', 'field_extraction_failures', 'field_sources', 'field_sources_retired', 'ipo_details', 'documents']) {
        await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE ipo_id = ${id}::uuid`);
      }
      await db.execute(sql`DELETE FROM ipos WHERE id = ${id}::uuid`);
    }
  }
  async function wrote(table: 'ipos' | 'ipo_details', column: string, lineageDoc: string | null) {
    await db.execute(sql`
      INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, data_lineage, updated_by)
      VALUES (${A}::uuid, ${table}, '', ${column}, 'DRHP', 100, ${lineageDoc === null ? null : JSON.stringify({ method: 'FILING_EXTRACTION', docType: 'PRICE_BAND_AD', documentId: lineageDoc })}::jsonb, 'FILING_PERSISTER')`);
  }
  const pages = (documentId: string, body: string) =>
    db.execute(sql`INSERT INTO document_pages (document_id, page_number, text) VALUES (${documentId}::uuid, 1, ${body})`);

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
      INSERT INTO ipos (id, company_name, slug, segment, offering_type, status, sector, face_value, cin, open_date, company_description)
      VALUES (${A}::uuid, 'Zzq222 Kanohar Testco Limited', 'zzq222-kanohar-testco', 'MAINBOARD', 'IPO', 'LISTED', 'Technology', 2, 'U31909UP1972PLC003635', '2026-09-08', ${DESC}),
             (${B}::uuid, 'Zzq222 Glass Wall Testco Limited', 'zzq222-glass-wall-testco', 'MAINBOARD', 'IPO', 'LISTED', 'Technology', 2, 'U74999MH2010PLC207187', '2026-09-08', ${DESC})`);
    await db.execute(sql`
      INSERT INTO documents (id, ipo_id, type, title, url, extraction_status, sha256) VALUES
        (${A_SHARED}::uuid, ${A}::uuid, 'PRICE_BAND_AD', 'ad', 'https://example.invalid/a.zip', 'COMPLETED', ${SHA}),
        (${B_SHARED}::uuid, ${B}::uuid, 'RATIOS_BASIS_ISSUE_PRICE', 'ratios', 'https://example.invalid/b.zip', 'PENDING', ${SHA}),
        (${A_PROSPECTUS}::uuid, ${A}::uuid, 'PROSPECTUS', 'own', 'https://example.invalid/p.pdf', 'COMPLETED', ${'d'.repeat(64)}),
        (${B_ADVERT}::uuid, ${B}::uuid, 'PRICE_BAND_AD', 'own ad', 'https://example.invalid/g.pdf', 'COMPLETED', ${'e'.repeat(64)})`);
    await pages(A_PROSPECTUS, KANOHAR_TEXT);
    await pages(B_ADVERT, GLASS_TEXT);
    await db.execute(sql`
      INSERT INTO ipo_details (ipo_id, data_source, company_description, compliance_officer, compliance_officer_email, compliance_officer_phone, fresh_issue, upi_cutoff_time)
      VALUES (${A}::uuid, 'DRHP', ${DESC}, 'Sagar Lambole', 'compliance@glasswallsystem.com', '+91 22 6103 3456', 600000000, '17:00')`);
    for (const c of ['companyDescription', 'complianceOfficer', 'complianceOfficerEmail', 'complianceOfficerPhone', 'freshIssue', 'upiCutoffTime']) await wrote('ipo_details', c, A_SHARED);
    await wrote('ipos', 'companyDescription', null); // the mirror: no lineage, written in the same extraction
  });

  const pairOf = async (ipo: string) => (await findSharedBytesPairs(db)).find((p) => p.ipo.id === ipo)!;

  it('FOREIGN by value_match on the Kanohar-shaped copy; the Glass Wall-shaped copy wrote nothing and stays UNDECIDED', async () => {
    const a = await pairOf(A);
    expect(a.coverFrom).toBe('none');
    expect(a.verdict).toMatchObject({ verdict: 'FOREIGN', by: 'value_match' });
    expect(a.evidence!.matched).toEqual(expect.arrayContaining(['ipo_details.companyDescription', 'ipo_details.complianceOfficer']));
    expect(a.evidence!.otherPages).toContain('PRICE_BAND_AD');
    expect((await pairOf(B)).verdict.verdict).toBe('UNDECIDED');
    const found = (await findForeignDocuments(db)).filter((d) => [A, B].includes(d.ipo.id));
    expect(found.map((d) => [d.documentId, d.leg])).toEqual([[A_SHARED, 'sha256']]);
  });

  it('apply clears every field the document wrote, the description mirror, deactivates it, and leaves the other IPO alone', async () => {
    await db.execute(sql`
      INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, rank1_source, rank2_source, state, manifest_version)
      VALUES (${A}::uuid, 'ipos', '', 'company_description', 'DOC', 'CHITTORGARH', 'SUPPLIED'::field_plan_state, 2)`);
    const [doc] = (await findForeignDocuments(db)).filter((d) => d.ipo.id === A);
    const dry = await repairForeignDocument(db, doc, { apply: false });
    expect(dry.cleared).toEqual(expect.arrayContaining(['ipo_details.freshIssue', 'ipo_details.upiCutoffTime', 'ipos.companyDescription (mirror of ipo_details.companyDescription)']));
    expect((await q(sql`SELECT compliance_officer FROM ipo_details WHERE ipo_id = ${A}::uuid`))[0].compliance_officer).toBe('Sagar Lambole'); // dry run writes nothing
    const r = await repairForeignDocument(db, doc, { apply: true });
    expect(r.deactivated).toBe(true);
    expect((await q(sql`SELECT state FROM ipo_field_plan WHERE ipo_id = ${A}::uuid AND field_name = 'company_description'`))[0].state).toBe('PENDING');
    const d = (await q(sql`SELECT company_description, compliance_officer, compliance_officer_email, compliance_officer_phone, fresh_issue, upi_cutoff_time FROM ipo_details WHERE ipo_id = ${A}::uuid`))[0];
    expect(Object.values(d).every((v) => v === null)).toBe(true);
    expect((await q(sql`SELECT company_description FROM ipos WHERE id = ${A}::uuid`))[0].company_description).toBeNull();
    expect((await q(sql`SELECT company_description FROM ipos WHERE id = ${B}::uuid`))[0].company_description).toBe(DESC);
    expect((await q(sql`SELECT is_active FROM documents WHERE id = ${A_SHARED}::uuid`))[0].is_active).toBe(false);
    expect((await q(sql`SELECT is_active FROM documents WHERE id = ${B_SHARED}::uuid`))[0].is_active).not.toBe(false);
    expect((await q(sql`SELECT count(*)::int AS n FROM field_sources_retired WHERE ipo_id = ${A}::uuid`))[0].n).toBeGreaterThanOrEqual(7);
  });

  it('a mirror column holding different text, or a pair whose own text prints a value, is left alone', async () => {
    await db.execute(sql`UPDATE ipos SET company_description = 'Kanohar own switchgear business description text' WHERE id = ${A}::uuid`);
    const [doc] = (await findForeignDocuments(db)).filter((d) => d.ipo.id === A);
    const r = await repairForeignDocument(db, doc, { apply: true });
    expect(r.cleared.join(',')).not.toContain('ipos.companyDescription');
    expect((await q(sql`SELECT company_description FROM ipos WHERE id = ${A}::uuid`))[0].company_description).toContain('switchgear');
  });

  it('OD-232: no page text on the other IPO\'s other documents: the copy that wrote values is FOREIGN by uncertain_owner, its values blank, the other copy untouched', async () => {
    await db.execute(sql`DELETE FROM document_pages WHERE document_id = ${B_ADVERT}::uuid`);
    const a = await pairOf(A);
    expect(a.verdict).toMatchObject({ verdict: 'FOREIGN', by: 'uncertain_owner' });
    expect((await pairOf(B)).verdict.verdict).toBe('UNDECIDED'); // B's copy wrote nothing here
    const [doc] = (await findForeignDocuments(db)).filter((d) => d.ipo.id === A);
    const r = await repairForeignDocument(db, doc, { apply: true });
    expect(r.deactivated).toBe(true);
    const d = (await q(sql`SELECT company_description, compliance_officer, fresh_issue FROM ipo_details WHERE ipo_id = ${A}::uuid`))[0];
    expect(Object.values(d).every((v) => v === null)).toBe(true);
    expect((await q(sql`SELECT company_description FROM ipos WHERE id = ${A}::uuid`))[0].company_description).toBeNull();
    expect((await q(sql`SELECT company_description FROM ipos WHERE id = ${B}::uuid`))[0].company_description).toBe(DESC);
  });

  it('OD-232 accepted cost: when both copies wrote values and neither has text evidence, both are FOREIGN by uncertain_owner', async () => {
    await db.execute(sql`DELETE FROM document_pages WHERE document_id IN (${A_PROSPECTUS}::uuid, ${B_ADVERT}::uuid)`);
    await db.execute(sql`
      INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, data_lineage, updated_by)
      VALUES (${B}::uuid, 'ipo_details', '', 'companyDescription', 'DRHP', 100, ${JSON.stringify({ method: 'FILING_EXTRACTION', docType: 'RATIOS_BASIS_ISSUE_PRICE', documentId: B_SHARED })}::jsonb, 'FILING_PERSISTER')`);
    await db.execute(sql`INSERT INTO ipo_details (ipo_id, data_source, company_description) VALUES (${B}::uuid, 'DRHP', ${DESC})`);
    expect((await pairOf(A)).verdict).toMatchObject({ verdict: 'FOREIGN', by: 'uncertain_owner' });
    expect((await pairOf(B)).verdict).toMatchObject({ verdict: 'FOREIGN', by: 'uncertain_owner' });
  });

  it('UNDECIDED when this IPO\'s own document prints one of the values (mixed)', async () => {
    await db.execute(sql`UPDATE document_pages SET text = text || ' Sagar Lambole' WHERE document_id = ${A_PROSPECTUS}::uuid`);
    expect((await pairOf(A)).verdict.verdict).toBe('UNDECIDED');
    expect((await findForeignDocuments(db)).filter((d) => d.ipo.id === A)).toEqual([]);
  });
});
