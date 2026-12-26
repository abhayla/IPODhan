// E-discount-known-late and E-corrigendum-new-ipo-blank-counts, on ipodhan_test.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { blankWorkedOutSplit } from '../../src/services/filing-persist-deps.js';
import { heldByCorrigendum } from '../../src/services/unchecked-corrigendum.js';

const RUN = Boolean(process.env.DATABASE_URL || process.env.TEST_DB_NAME);
const IPO = '00000000-0000-4000-8000-000000065001';
const NOTICE = '00000000-0000-4000-8000-000000065101';

describe.skipIf(!RUN)('discounted split and notice families (ipodhan_test)', () => {
  let db: any;
  const q = async (text: ReturnType<typeof sql>) => ((await db.execute(text)) as { rows: any[] }).rows;
  const wipe = async () => {
    for (const t of ['field_sources', 'field_sources_retired', 'ipo_field_plan', 'ipo_valuation', 'ipo_details', 'documents']) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE ipo_id = ${IPO}::uuid`);
    }
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
  };
  const legs = async () => (await q(sql`SELECT fresh_issue, ofs_issue FROM ipo_details WHERE ipo_id = ${IPO}::uuid`))[0];
  const clear = (over: Partial<Parameters<typeof blankWorkedOutSplit>[1]> = {}) =>
    blankWorkedOutSplit(db, { ipoId: IPO, documentDiscount: null, documentEmployeePortion: false, written: new Set(), ...over });

  const source = (field: string, by: string, workedOut: boolean) =>
    db.execute(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, data_lineage)
      VALUES (${IPO}::uuid, 'ipo_details', '', ${field}, ${by}, ${JSON.stringify({ workedOut })}::jsonb)`);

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
    await db.execute(sql`INSERT INTO ipos (id, company_name, slug, segment, offering_type, status, price_range_max)
      VALUES (${IPO}::uuid, 'Zzq065 Testco Limited', 'zzq065-testco', 'SME', 'IPO', 'UPCOMING', 57)`);
    await db.execute(sql`INSERT INTO ipo_details (ipo_id, fresh_issue, ofs_issue, data_source) VALUES (${IPO}::uuid, 1208400000, 296400000, 'DRHP')`);
  });

  it('keeps both amounts while there is no employee portion and no discount', async () => {
    await source('freshIssue', 'DRHP', true);
    expect(await clear()).toEqual([]);
  });

  it('keeps printed amounts that equal shares x price (advert first, red herring re-read)', async () => {
    await source('freshIssue', 'DRHP', false);
    await source('ofsIssue', 'DRHP', false);
    expect(await clear({ documentEmployeePortion: true })).toEqual([]);
    expect(Number((await legs()).fresh_issue)).toBe(1208400000);
  });

  it('blanks worked-out amounts once a discount is announced, and retires their source records', async () => {
    await source('freshIssue', 'DRHP', true);
    await source('ofsIssue', 'DRHP', true);
    expect(await clear({ documentDiscount: 5 })).toEqual(['freshIssue', 'ofsIssue']);
    expect(await legs()).toEqual({ fresh_issue: null, ofs_issue: null });
    expect(await q(sql`SELECT count(*)::int AS n FROM field_sources_retired WHERE ipo_id = ${IPO}::uuid`)).toEqual([{ n: 2 }]);
  });

  it('drops the receipt of a blanked amount, so the field walk cannot supply it again', async () => {
    await db.execute(sql`INSERT INTO documents (id, ipo_id, type, title, url, extraction_status, sequence_number, sha256)
      VALUES (${NOTICE}::uuid, ${IPO}::uuid, 'RHP', 'zzq065', 'https://example.test/zzq065-rhp.pdf', 'COMPLETED', 2, ${'e'.repeat(64)})`);
    await db.execute(sql`INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value)
      VALUES (${NOTICE}::uuid, 'ipo_details', '', 'freshIssue', '1208400000'), (${NOTICE}::uuid, 'ipo_details', '', 'ofsIssue', '111')`);
    await source('freshIssue', 'DRHP', true);
    await source('ofsIssue', 'DRHP', true);
    await clear({ documentDiscount: 5 });
    expect(await q(sql`SELECT field_name FROM document_field_receipts WHERE document_id = ${NOTICE}::uuid`)).toEqual([{ field_name: 'ofsIssue' }]);
  });

  it('keeps an amount this read wrote, an admin amount and another source\'s', async () => {
    await source('freshIssue', 'DRHP', true);
    await source('ofsIssue', 'ADMIN', true);
    expect(await clear({ documentDiscount: 5, written: new Set(['freshIssue']) })).toEqual([]);
  });

  /** Every place a blanked or held amount lives. */
  const everywhere = async () => ({
    stored: await legs(),
    sources: (await q(sql`SELECT field_name FROM field_sources WHERE ipo_id = ${IPO}::uuid ORDER BY 1`)).map((r) => r.field_name),
    retired: (await q(sql`SELECT field_name FROM field_sources_retired WHERE ipo_id = ${IPO}::uuid ORDER BY 1`)).map((r) => r.field_name),
    plan: (await q(sql`SELECT field_name, state FROM ipo_field_plan WHERE ipo_id = ${IPO}::uuid ORDER BY 1`)).map((r) => `${r.field_name}:${r.state}`),
    receipts: (await q(sql`SELECT r.field_name FROM document_field_receipts r JOIN documents d ON d.id = r.document_id
      WHERE d.ipo_id = ${IPO}::uuid ORDER BY 1`)).map((r) => r.field_name),
  });

  it('agrees in every place: held (no discount), after the blank, and on a second read', async () => {
    await db.execute(sql`INSERT INTO documents (id, ipo_id, type, title, url, extraction_status, sequence_number, sha256)
      VALUES (${NOTICE}::uuid, ${IPO}::uuid, 'RHP', 'zzq065', 'https://example.test/zzq065-rhp.pdf', 'COMPLETED', 2, ${'e'.repeat(64)})`);
    await db.execute(sql`INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value)
      VALUES (${NOTICE}::uuid, 'ipo_details', '', 'freshIssue', '1208400000'), (${NOTICE}::uuid, 'ipo_details', '', 'ofsIssue', '296400000')`);
    for (const f of ['fresh_issue', 'ofs_issue']) {
      await db.execute(sql`INSERT INTO ipo_field_plan (ipo_id, table_name, row_key, field_name, state, manifest_version) VALUES (${IPO}::uuid, 'ipo_details', '', ${f}, 'SUPPLIED', '1')`);
    }
    await source('freshIssue', 'DRHP', true);
    await source('ofsIssue', 'DRHP', true);

    const before = await everywhere();
    expect(await clear()).toEqual([]);
    expect(await everywhere()).toEqual(before);

    await clear({ documentDiscount: 5 });
    const blanked = {
      stored: { fresh_issue: null, ofs_issue: null },
      sources: [],
      retired: ['freshIssue', 'ofsIssue'],
      plan: ['fresh_issue:PENDING', 'ofs_issue:PENDING'],
      receipts: [],
    };
    expect(await everywhere()).toEqual(blanked);

    expect(await clear({ documentDiscount: 5 })).toEqual([]);
    expect(await everywhere()).toEqual(blanked);
  });

  it('reads the notice pages from document_pages; no page means unread', async () => {
    await db.execute(sql`INSERT INTO documents (id, ipo_id, type, title, url, extraction_status, sequence_number, sha256)
      VALUES (${NOTICE}::uuid, ${IPO}::uuid, 'CORRIGENDUM', 'zzq065', 'https://example.test/zzq065.pdf', 'COMPLETED', 1, ${'f'.repeat(64)})`);
    expect([...(await heldByCorrigendum(db, IPO))]).toContain('shareCounts');
    const text = `This is a corrigendum to the Red Herring Prospectus. ${'Investors should note the change. '.repeat(8)}The e-mail ID shall be read as a@b.in.`;
    await db.execute(sql`INSERT INTO document_pages (document_id, page_number, text) VALUES (${NOTICE}::uuid, 1, ${text})`);
    expect([...(await heldByCorrigendum(db, IPO))]).toEqual([]);
  });
});
