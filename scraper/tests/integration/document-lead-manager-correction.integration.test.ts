import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runDocumentLeadManagerCorrectionPass } from '../../src/services/document-lead-manager-correction';

/**
 * E-lead-manager-stale-rows on real Postgres (ipodhan_test), with the a-j-packaging-ltd shape of 23 Dec 2026:
 * NSE's cut name stored, the RHP's full name only in the document receipt.
 * Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/document-lead-manager-correction.integration.test.ts
 */
const TODAY = '2026-12-23';
const CUT = 'A Financial Service Private Limited';
const FULL = 'D & A Financial Services Private Limited';
// slug -> [close date, field_sources owner]
const FIXTURES: Record<string, [string, string]> = {
  'dlm-cut': ['2026-12-03', 'NSE'],
  'dlm-admin': ['2026-12-03', 'ADMIN'],
  'dlm-old': ['2026-10-03', 'NSE'],
};

let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'dlm-%'`);
const run = () => runDocumentLeadManagerCorrectionPass({ db: db as never, redis: null, today: TODAY, windowDays: 30, caller: 'test' });

describe.skipIf(!process.env.DATABASE_URL)('lead manager correction from the offer document on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    for (const [slug, [close, owner]] of Object.entries(FIXTURES)) {
      const [{ id }] = await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, segment, close_date, lead_managers)
        VALUES (${slug}, ${slug}, 'LISTED', 'IPO', 'SME', ${close}::date, ${JSON.stringify([CUT])}::jsonb) RETURNING id::text AS id`);
      await q(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source) VALUES (${id}::uuid, 'ipos', '', 'leadManagers', ${owner}::scraper_source)`);
      const [{ doc }] = await q(sql`INSERT INTO documents (ipo_id, type, title, url, filing_date, extraction_status, extracted_at)
        VALUES (${id}::uuid, 'RHP', 'RHP', ${`https://nsearchives.nseindia.com/content/ipo/${slug}.zip`}, '2026-11-18', 'COMPLETED', now()) RETURNING id::text AS doc`);
      await q(sql`INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value, source_text)
        VALUES (${doc}::uuid, 'ipos', '', 'leadManagers', ${JSON.stringify([FULL])}, 'TEXT')`);
    }
  });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('writes the document name once, with source and child row; keeps an admin value; only reports an older close', async () => {
    const first = await run();
    expect(first).toMatchObject({ corrected: ['dlm-cut'], olderWouldCorrect: ['dlm-old'], failed: [] });
    const stored = Object.fromEntries((await q(sql`SELECT slug, lead_managers AS lm FROM ipos WHERE slug LIKE 'dlm-%'`)).map((r) => [r.slug, r.lm]));
    expect(stored).toEqual({ 'dlm-cut': [FULL], 'dlm-admin': [CUT], 'dlm-old': [CUT] });
    const prov = await q(sql`SELECT fs.source::text AS source, fs.previous_source::text AS previous FROM field_sources fs JOIN ipos i ON i.id = fs.ipo_id WHERE i.slug = 'dlm-cut' AND fs.field_name = 'leadManagers'`);
    expect(prov).toEqual([{ source: 'DRHP', previous: 'NSE' }]);
    const brlm = await q(sql`SELECT m.name FROM ipo_intermediaries m JOIN ipos i ON i.id = m.ipo_id WHERE i.slug = 'dlm-cut' AND m.role = 'BRLM'`);
    expect(brlm).toEqual([{ name: FULL }]);
    expect((await run()).corrected).toEqual([]);
  });
});
