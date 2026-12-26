// E-discount-known-late and E-corrigendum-new-ipo-blank-counts, on ipodhan_test.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { clearDiscountedSplit } from '../../src/services/discount-split-clear.js';
import { heldByCorrigendum } from '../../src/services/unchecked-corrigendum.js';

const RUN = Boolean(process.env.DATABASE_URL || process.env.TEST_DB_NAME);
const IPO = '00000000-0000-4000-8000-000000065001';
const NOTICE = '00000000-0000-4000-8000-000000065101';
const NO_COUNTS = { freshIssue: null, ofsIssue: null };

describe.skipIf(!RUN)('discounted split and notice families (ipodhan_test)', () => {
  let db: any;
  const q = async (text: ReturnType<typeof sql>) => ((await db.execute(text)) as { rows: any[] }).rows;
  const wipe = async () => {
    for (const t of ['field_sources', 'field_sources_retired', 'ipo_valuation', 'ipo_details', 'documents']) {
      await db.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE ipo_id = ${IPO}::uuid`);
    }
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
  };
  const legs = async () => (await q(sql`SELECT fresh_issue, ofs_issue FROM ipo_details WHERE ipo_id = ${IPO}::uuid`))[0];
  const clear = (over: Partial<Parameters<typeof clearDiscountedSplit>[1]> = {}) =>
    clearDiscountedSplit(db, { ipoId: IPO, documentDiscount: null, documentEmployeePortion: false, documentCounts: NO_COUNTS, written: new Set(), ...over });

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
    await db.execute(sql`INSERT INTO ipo_valuation (ipo_id, pricing_event, fresh_shares_at_cap, ofs_shares)
      VALUES (${IPO}::uuid, 'PROSPECTUS', 21200000, 5200000)`);
  });

  it('keeps both amounts while there is no employee portion and no discount', async () => {
    expect(await clear()).toEqual([]);
    expect(Number((await legs()).fresh_issue)).toBe(1208400000);
  });

  it('blanks both once a later document announces a discount, and retires their source records', async () => {
    await db.execute(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source)
      VALUES (${IPO}::uuid, 'ipo_details', '', 'freshIssue', 'DRHP')`);
    expect(await clear({ documentDiscount: 5 })).toEqual(['freshIssue', 'ofsIssue']);
    expect(await legs()).toEqual({ fresh_issue: null, ofs_issue: null });
    expect(await q(sql`SELECT field_name FROM field_sources_retired WHERE ipo_id = ${IPO}::uuid`)).toEqual([{ field_name: 'freshIssue' }]);
  });

  it('keeps an amount this read wrote and an admin amount', async () => {
    await db.execute(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source)
      VALUES (${IPO}::uuid, 'ipo_details', '', 'ofsIssue', 'ADMIN')`);
    expect(await clear({ documentDiscount: 5, written: new Set(['freshIssue']) })).toEqual([]);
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
