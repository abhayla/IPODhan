import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import { configureUtcTimestampParsing } from '@ipodhan/shared/db';

/**
 * OD-246 on Postgres (ipodhan_test): the post-listing price job is the only writer of the
 * per-exchange quote columns, each with its own as-of, forward-only; current_price and
 * current_gain_percent follow the same NSE-first rule the readers use; the as-of round-trips
 * with drift 0; an admin hold on a column is respected; a row the listing step has not made is
 * never created.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = 'OD245 Current Quote Fixture Limited';
const NOW = new Date('2026-09-24T06:45:00Z');
const T1 = new Date('2026-09-24T06:40:00Z');
const T2 = new Date('2026-09-24T06:44:00Z');

let pool: Pool | null = null;
let db: ReturnType<typeof drizzle> | null = null;
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] } as never;

async function cleanup() {
  const rows = await db!.select({ id: schema.ipos.id }).from(schema.ipos).where(eq(schema.ipos.companyName, NAME));
  for (const r of rows) await db!.delete(schema.ipos).where(eq(schema.ipos.id, r.id));
}
async function seed(withRow = true): Promise<string> {
  const [row] = await db!.insert(schema.ipos).values({
    companyName: NAME, slug: 'od245-current-quote-fixture-limited', status: 'LISTED', segment: 'MAINBOARD', offeringType: 'IPO', symbol: 'OD245FIX', listingDate: '2026-09-17',
  } as any).returning({ id: schema.ipos.id });
  if (withRow) {
    await db!.insert(schema.listingPerformance).values({ ipoId: row.id, listingPrice: 120, issuePrice: 100, dataSource: 'SCRAPER' } as any);
  }
  return row.id;
}
const lp = async (id: string) => (await pool!.query(
  `SELECT current_price::text p, current_price_nse::text nse, current_price_bse::text bse, current_gain_percent::text g, current_price_nse_as_of::text nse_t, current_price_bse_as_of::text bse_t FROM listing_performance WHERE ipo_id=$1`, [id])).rows[0];

beforeAll(async () => {
  if (!DATABASE_URL) return;
  configureUtcTimestampParsing();
  pool = new Pool({ connectionString: DATABASE_URL, max: 4, options: '-c timezone=UTC' });
  db = drizzle(pool, { schema });
});
beforeEach(async () => { if (db) await cleanup(); });
afterAll(async () => { if (db) await cleanup(); await pool?.end(); });

describe.skipIf(!DATABASE_URL)('listing_performance.writeCurrentQuotes (OD-246)', () => {
  const repo = () => new ListingPerformanceRepository(db as any, noRedis);

  it('writes both quotes with their own as-of; headline price and gain follow NSE first; as-of drift 0', async () => {
    const id = await seed();
    const r = await repo().writeCurrentQuotes({ ipoId: id, now: NOW, nse: { price: 130, asOf: T2 }, bse: { price: 131, asOf: T1 } });
    expect(r.written.sort()).toEqual(['currentGainPercent', 'currentPrice', 'currentPriceBse', 'currentPriceBseAsOf', 'currentPriceNse', 'currentPriceNseAsOf']);
    expect(await lp(id)).toEqual({ p: '130.00', nse: '130.00', bse: '131.00', g: '30.00', nse_t: '2026-09-24 06:44:00', bse_t: '2026-09-24 06:40:00' });
  });

  it('never moves a quote backwards, and a BSE-only run keeps the fresher NSE headline', async () => {
    const id = await seed();
    await repo().writeCurrentQuotes({ ipoId: id, now: NOW, nse: { price: 130, asOf: T2 } });
    const r = await repo().writeCurrentQuotes({ ipoId: id, now: NOW, nse: { price: 90, asOf: T1 }, bse: { price: 131, asOf: T1 } });
    expect(r.written).toContain('currentPriceBse');
    const row = await lp(id);
    expect(row.nse).toBe('130.00');
    expect(row.p).toBe('130.00');
    expect(row.g).toBe('30.00');
  });

  it('does not create a row the listing step has not made', async () => {
    const id = await seed(false);
    const r = await repo().writeCurrentQuotes({ ipoId: id, now: NOW, nse: { price: 130, asOf: T2 } });
    expect(r.written).toEqual([]);
    expect((await pool!.query('SELECT 1 FROM listing_performance WHERE ipo_id=$1', [id])).rowCount).toBe(0);
  });

  it('leaves an admin-held column as stored', async () => {
    const id = await seed();
    await pool!.query(`INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected) VALUES ($1,'listing_performance','currentPriceNse',true)`, [id]);
    await repo().writeCurrentQuotes({ ipoId: id, now: NOW, nse: { price: 130, asOf: T2 }, bse: { price: 131, asOf: T1 } });
    const row = await lp(id);
    expect(row.nse).toBeNull();
    expect(row.nse_t).toBeNull();
    expect(row.bse).toBe('131.00');
  });

  it('upsert never writes a job-owned quote column (a report-25 style caller cannot set a price)', async () => {
    const id = await seed();
    await repo().writeCurrentQuotes({ ipoId: id, now: NOW, nse: { price: 130, asOf: T2 } });
    await repo().upsert({ ipoId: id, listingPrice: 125, issuePrice: 100, currentPrice: 999, currentPriceNse: 999, currentPriceBse: 998, currentGainPercent: '899.00', dataSource: 'SCRAPER' } as any);
    const row = await lp(id);
    expect(row.nse).toBe('130.00');
    expect(row.bse).toBeNull();
    expect(row.p).toBe('130.00');
    expect(row.g).toBe('30.00');
    const lpRow = await pool!.query('SELECT listing_price::text AS l FROM listing_performance WHERE ipo_id=$1', [id]);
    expect(lpRow.rows[0].l).toBe('125.00');
  });

  it('headline follows the newer as-of: a fresher BSE quote beats an older NSE one (W2)', async () => {
    if (!db) return;
    const id = await seed();
    await repo().writeCurrentQuotes({ ipoId: id, now: NOW, nse: { price: 130, asOf: T1 } });
    await repo().writeCurrentQuotes({ ipoId: id, now: NOW, bse: { price: 140, asOf: T2 } });
    const r = await lp(id);
    expect(Number(r.p)).toBe(140);
    expect(r.g).toBe('40.00');
  });
});
