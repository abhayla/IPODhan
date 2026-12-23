import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { hasSecondSourceSql, sqlRows } from '../../src/services/identity-db';

/**
 * E-isin-draft-kept: an ISIN read from Chittorgarh counts as a second source once one of this IPO's own
 * offer documents printed the same ISIN.
 *
 *   cd scraper && npx vitest run -c vitest.integration.config.ts tests/integration/isin-second-source.integration.test.ts
 */
const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-0000000b1c02';
const DOC = '00000000-0000-4000-8000-0000000b1c03';
const ISIN = 'INE2HP101027';

let db: Awaited<ReturnType<typeof getTestDb>>;

const hasSecond = async () =>
  sqlRows<{ second: boolean }>(await db.execute(sql`SELECT ${hasSecondSourceSql('i')} AS second FROM ipos i WHERE i.id = ${IPO}::uuid`))[0].second;

async function receipt(value: string, sourceText: string, type = 'RHP', active = true) {
  await db.execute(sql`INSERT INTO documents (id, ipo_id, type, title, url, is_active) VALUES (${DOC}::uuid, ${IPO}::uuid, ${type}, 'Offer document', 'https://example.test/rhp.pdf', ${active})`);
  await db.execute(sql`INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value, source_text)
    VALUES (${DOC}::uuid, 'ipos', '', 'isin', ${value}, ${sourceText})`);
}

describe.skipIf(!DATABASE_URL)('E-isin-draft-kept: the offer document as the second source of a Chittorgarh ISIN', () => {
  beforeAll(async () => {
    db = await getTestDb();
  });
  afterAll(async () => {
    if (db) await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
    await cleanupTestDb();
  });
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
    await db.execute(sql`INSERT INTO ipos (id, company_name, slug, category, status, isin)
      VALUES (${IPO}::uuid, 'Isin Proof Limited', 'isin-second-source-proof', 'MAINBOARD', 'UPCOMING', ${ISIN})`);
    await db.execute(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source) VALUES (${IPO}::uuid, 'ipos', '', 'isin', 'CHITTORGARH')`);
  });

  it('a Chittorgarh ISIN alone is no second source', async () => {
    expect(await hasSecond()).toBe(false);
  });

  it.each(['DRHP', 'RHP', 'PROSPECTUS'])('the same ISIN printed by the %s counts', async (type) => {
    await receipt(ISIN, 'TEXT', type);
    expect(await hasSecond()).toBe(true);
  });

  it.each([
    ['another ISIN', 'INE455K01017', 'TEXT', 'RHP', true],
    ['an OCR read', ISIN, 'OCR', 'RHP', true],
    ['a replaced document', ISIN, 'TEXT', 'RHP', false],
  ])('%s does not count', async (_what, value, sourceText, type, active) => {
    await receipt(value, sourceText, type, active);
    expect(await hasSecond()).toBe(false);
  });
});
