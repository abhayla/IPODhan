import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { listingDayWriter, loadListingDayRows } from '../../src/services/listing-day-price-store';
import { createNoopRedisClient } from '../../scripts/lib/repair-tool';

/** Row E-listing-date-hannah on real Postgres: the first trading day replaces a stored listing date, with its source. */
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'ld1-%'`);
const price = { kind: 'price' as const, exchange: 'BSE' as const, url: 'https://example.test/bse.csv', isin: 'INE0JVH01012', open: 65, high: 68.25, low: 61.75, close: 68.25, issuePrice: 70, gainPercent: -7.14 };
const row = async (slug: string) => (await loadListingDayRows()).find((r) => r.slug === slug)!;

describe.skipIf(!process.env.DATABASE_URL)('listing date from the first trading day', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    for (const slug of ['ld1-moved', 'ld1-admin', 'ld1-locked', 'ld1-price-held']) {
      await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, open_date, close_date, listing_date, isin, scraper_locked)
        VALUES (${slug}, ${slug}, 'LISTED', 'IPO', '2026-01-22', '2026-01-28', '2026-02-01', NULL, ${slug === 'ld1-locked'})`);
    }
    await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence) SELECT id, 'ipos', 'listingDate', 'CHITTORGARH'::scraper_source, 60 FROM ipos WHERE slug = 'ld1-moved'`);
    await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence) SELECT id, 'ipos', 'listingDate', 'ADMIN'::scraper_source, 100 FROM ipos WHERE slug = 'ld1-admin'`);
    await q(sql`INSERT INTO listing_performance (ipo_id, company_name, listing_date, issue_price, listing_price, data_source)
      SELECT id, company_name, listing_date, 70, 99, 'MANUAL' FROM ipos WHERE slug = 'ld1-price-held'`);
    await q(sql`INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected)
      SELECT id, 'listing_performance', 'listingPrice', true FROM ipos WHERE slug = 'ld1-price-held'`);
  });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('the loader marks an admin-owned or locked date as held', async () => {
    expect((await row('ld1-moved')).dateHeld).toBe(false);
    expect((await row('ld1-admin')).dateHeld).toBe(true);
    expect((await row('ld1-locked')).dateHeld).toBe(true);
    expect((await row('ld1-moved')).closeDate).toBe('2026-01-28');
  });

  it('writes the first trading day to the IPO and its listing record, sourced to the exchange', async () => {
    const c = await row('ld1-moved');
    await listingDayWriter(createNoopRedisClient() as never)({ ...c, listingDate: '2026-02-02', movedFrom: c.listingDate }, price);
    const [after] = await q(sql`SELECT i.listing_date::text AS d, p.listing_date::text AS pd, s.source::text AS source, s.previous_value AS prev
      FROM ipos i JOIN listing_performance p ON p.ipo_id = i.id
      JOIN field_sources s ON s.ipo_id = i.id AND s.table_name = 'ipos' AND s.field_name = 'listingDate' WHERE i.slug = 'ld1-moved'`);
    expect(after.d).toBe('2026-02-02');
    expect(after.pd.slice(0, 10)).toBe('2026-02-02');
    expect(after.source).toBe('BSE');
    expect(String(after.prev)).toContain('2026-02-01');
  });

  it('a lock placed after the read stops the whole write', async () => {
    const c = await row('ld1-locked');
    await listingDayWriter(createNoopRedisClient() as never)({ ...c, listingDate: '2026-02-02', movedFrom: c.listingDate }, price);
    const [after] = await q(sql`SELECT listing_date::text AS d, (SELECT count(*)::int FROM listing_performance p WHERE p.ipo_id = i.id) AS n FROM ipos i WHERE slug = 'ld1-locked'`);
    expect(after).toEqual({ d: '2026-02-01', n: 0 });
  });

  it('moves the listing record date when an admin holds the price, and leaves that price alone', async () => {
    const c = await row('ld1-price-held');
    expect(c.adminHeld).toBe(true);
    await listingDayWriter(createNoopRedisClient() as never)({ ...c, listingDate: '2026-02-02', movedFrom: c.listingDate }, price);
    const [after] = await q(sql`SELECT i.listing_date::text AS d, p.listing_date::text AS pd, p.listing_price::float8 AS price, p.issue_price::float8 AS issue, p.data_source::text AS source
      FROM ipos i JOIN listing_performance p ON p.ipo_id = i.id WHERE i.slug = 'ld1-price-held'`);
    expect(after.pd.slice(0, 10)).toBe('2026-02-02');
    expect(after).toMatchObject({ d: '2026-02-02', price: 99, issue: 70, source: 'MANUAL' });
  });
});
