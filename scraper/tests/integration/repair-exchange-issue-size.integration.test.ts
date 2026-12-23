import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { applyExchangeSizeRepair, decideExchangeIssueSize, findExchangeSizeRows } from '../../src/services/exchange-issue-size-repair';
import { loadFiledDocumentValue } from '../../src/services/rank-order-live';

/**
 * Row E-exchange-size-repair on real Postgres: the class query, both writes and the filed-document read behind the
 * hold. Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/repair-exchange-issue-size.integration.test.ts
 */
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (t: ReturnType<typeof sql>) => ((await db.execute(t)) as { rows: any[] }).rows;
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'xis-%'`);
const redis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] };

async function seed(slug: string, size: number, source: string, receipt: string | null, offering = 'IPO') {
  const id = (await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, issue_size, face_value)
    VALUES (${slug}, ${slug}, 'CLOSED', ${offering}, ${size}, 1) RETURNING id`))[0].id;
  await q(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, updated_by)
    VALUES (${id}, 'ipos', '', 'issueSize', ${source}::scraper_source, 100, 'seed')`);
  if (receipt) {
    const doc = (await q(sql`INSERT INTO documents (ipo_id, type, title, url, is_active)
      VALUES (${id}, 'RHP', ${slug}, ${'https://example.invalid/' + slug}, true) RETURNING id`))[0].id;
    for (const [field, value] of [['issueSize', receipt], ['faceValue', '1']]) {
      await q(sql`INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value, source_text)
        VALUES (${doc}, 'ipos', '', ${field}, ${value}, 'TEXT')`);
    }
  }
  return id as string;
}

describe.skipIf(!process.env.DATABASE_URL)('exchange issue size repair on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    await seed('xis-doc', 5870100000, 'BSE', '11126030000');
    await seed('xis-blank', 472369600, 'NSE', null);
    await seed('xis-rights', 90000000, 'BSE', null, 'RIGHTS');
    await seed('xis-cg', 90000000, 'CHITTORGARH', null);
  });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('plans, writes the document figure, blanks the rest, and finds nothing on a second run', async () => {
    const mine = async () => (await findExchangeSizeRows(db as never)).filter((r) => r.slug.startsWith('xis-'));
    const rows = (await mine()).map((r) => (r.slug === 'xis-blank' ? { ...r, websiteReadings: [900000000] } : r));
    expect(rows.map((r) => r.slug).sort()).toEqual(['xis-blank', 'xis-doc', 'xis-rights']);
    for (const row of rows) {
      const decision = decideExchangeIssueSize(row);
      if (decision.action === 'KEEP') continue;
      expect(await applyExchangeSizeRepair(db as never, redis as never, row, decision)).toBe(decision.action === 'WRITE' ? 'WRITTEN' : 'BLANKED');
      expect(await applyExchangeSizeRepair(db as never, redis as never, row, decision)).toBe('CHANGED');
    }
    const stored = await q(sql`SELECT i.slug, i.issue_size::text AS size, f.source::text AS source FROM ipos i
      LEFT JOIN field_sources f ON f.ipo_id = i.id AND f.field_name = 'issueSize' WHERE i.slug LIKE 'xis-%' ORDER BY i.slug`);
    expect(stored).toEqual([
      { slug: 'xis-blank', size: null, source: null },
      { slug: 'xis-cg', size: '90000000.00', source: 'CHITTORGARH' },
      { slug: 'xis-doc', size: '11126030000.00', source: 'DRHP' },
      { slug: 'xis-rights', size: '90000000.00', source: 'BSE' },
    ]);
    expect((await mine()).map((r) => r.slug)).toEqual(['xis-rights']);
  });

  it('blanks the smaller exchange figure of one offer stored on two rows, and keeps the larger', async () => {
    const twin = async (slug: string, size: number, source: string) => {
      const id = await seed(slug, size, source, null);
      await q(sql`UPDATE ipos SET cin = 'U85110DL2017PLC322623', open_date = '2026-09-01' WHERE id = ${id}::uuid`);
    };
    await twin('xis-twin-nse', 749936590, 'NSE');
    await twin('xis-twin-bse', 1250000000, 'BSE');
    const rows = (await findExchangeSizeRows(db as never)).filter((r) => r.slug.startsWith('xis-twin-'));
    expect(Object.fromEntries(rows.map((r) => [r.slug, decideExchangeIssueSize(r)]))).toEqual({
      'xis-twin-nse': { action: 'BLANK', reason: 'SAME_OFFER_ROW_LARGER' },
      'xis-twin-bse': { action: 'KEEP', reason: 'UNCHECKED_NEEDS_REVIEW' },
    });
  });

  it('reads what the filed offer document states for a held field', async () => {
    const id = (await q(sql`SELECT id FROM ipos WHERE slug = 'xis-doc'`))[0].id;
    expect(await loadFiledDocumentValue(id, 'face_value')).toBe('1');
    expect(await loadFiledDocumentValue(id, 'lot_size')).toBeNull();
    // A corrigendum filed after the RHP wins even when the RHP was fetched later (review W3).
    const doc = (await q(sql`INSERT INTO documents (ipo_id, type, title, url, is_active, filing_date, uploaded_at)
      VALUES (${id}, 'CORRIGENDUM', 'c', 'https://example.invalid/xis-c', true, '2099-01-01', '2020-01-01') RETURNING id`))[0].id;
    await q(sql`INSERT INTO document_field_receipts (document_id, table_name, row_key, field_name, value, source_text)
      VALUES (${doc}, 'ipos', '', 'faceValue', '10', 'TEXT')`);
    expect(await loadFiledDocumentValue(id, 'face_value')).toBe('10');
  });
});
