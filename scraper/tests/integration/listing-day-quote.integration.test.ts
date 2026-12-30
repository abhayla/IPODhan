/** Requirement 1.11: the intraday write fills blanks only, and the daily file then confirms or replaces it (D216). */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { listingDayQuoteWriter, listingDayWriter, loadListingDayRows } from '../../src/services/listing-day-price-store';
import { runListingDayPrices, selectListingDayCandidates } from '../../src/scrapers/listing-day-price-step';
import { createNoopRedisClient } from '../../scripts/lib/repair-tool';

let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const clear = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'ldq-%'`);
const DAY = '2026-12-29';

async function seed(slug: string, locked = false) {
  await q(sql`INSERT INTO ipos (company_name, slug, status, segment, offering_type, listing_date, isin, symbol, listing_exchanges, price_range_min, price_range_max, scraper_locked)
    VALUES (${slug}, ${slug}, 'CLOSED', 'SME', 'IPO', ${DAY}, 'INE1CBG01019', 'ECOFUEL', '["NSE"]'::jsonb, 102, 108, ${locked})`);
}
const candidate = async (slug: string) => (await loadListingDayRows()).find((r) => r.slug === slug)!;
const stored = async (slug: string) => (await q(sql`SELECT p.listing_price::float8 AS price, p.listing_open_price::float8 AS open, p.listing_close_price::float8 AS close,
  p.listing_gain_percent::float8 AS gain, p.issue_price::float8 AS issue FROM ipos i JOIN listing_performance p ON p.ipo_id = i.id WHERE i.slug = ${slug}`))[0];
const writer = () => listingDayQuoteWriter(createNoopRedisClient() as never);
const quote = { exchange: 'NSE' as const, url: 'https://example.test/q', open: 90, close: null, issuePrice: 108 };

describe.skipIf(!process.env.DATABASE_URL)('listing-day quote writes', () => {
  beforeAll(async () => { db = await getTestDb(); await clear(); });
  beforeEach(clear);
  afterAll(async () => { await clear(); await cleanupTestDb(); });

  it('writes the open into blanks, never over a stored figure, then the close; the daily file replaces both', async () => {
    await seed('ldq-eco');
    const c = await candidate('ldq-eco');
    expect(c).toMatchObject({ priceBandMin: 102, priceBandMax: 108, segment: 'SME', hidden: false });
    expect(await writer()(c, quote)).toEqual({ open: true, close: false });
    expect(await stored('ldq-eco')).toMatchObject({ price: 90, open: 90, close: null, gain: -16.67, issue: 108 });
    expect(await writer()(c, { ...quote, open: 95, close: 87 })).toEqual({ open: false, close: true });
    expect(await stored('ldq-eco')).toMatchObject({ price: 90, open: 90, close: 87 });

    // A quote figure is unconfirmed: the file is still read, and wins.
    const waiting = selectListingDayCandidates([await candidate('ldq-eco')], DAY, 0);
    expect(waiting.map((r) => [r.fileConfirmedBy, r.closeUnconfirmed])).toEqual([[null, true]]);
    await runListingDayPrices(waiting, {
      today: DAY,
      fetchFile: async (exchange) => ({ state: 'ok', url: 'https://example.test/f', rows: exchange === 'NSE'
        ? [{ exchange: 'NSE', date: DAY, isin: 'INE1CBG01019', scripCode: '', symbol: 'ECOFUEL', series: 'ST', open: 91, high: 92, low: 85, close: 85.5, prevClose: 108 }]
        : [] }),
      write: listingDayWriter(createNoopRedisClient() as never),
    });
    expect(await stored('ldq-eco')).toMatchObject({ price: 91, open: 91, close: 85.5 });
    expect(selectListingDayCandidates([await candidate('ldq-eco')], DAY, 0)).toEqual([]);
  });

  it('writes nothing on a locked IPO, a held field or an admin price', async () => {
    await seed('ldq-locked', true);
    await seed('ldq-held');
    await seed('ldq-manual');
    await q(sql`INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected) SELECT id, 'listing_performance', 'listingPrice', true FROM ipos WHERE slug = 'ldq-held'`);
    await q(sql`INSERT INTO listing_performance (ipo_id, company_name, listing_date, listing_price, data_source) SELECT id, company_name, listing_date, 99, 'MANUAL' FROM ipos WHERE slug = 'ldq-manual'`);
    for (const slug of ['ldq-locked', 'ldq-held', 'ldq-manual']) expect(await writer()(await candidate(slug), quote)).toEqual({ open: false, close: false });
    expect(await stored('ldq-manual')).toMatchObject({ price: 99, open: null });
  });

  it('leaves the price for the daily file to confirm when the admin had typed only the issue price', async () => {
    await seed('ldq-issue');
    await q(sql`INSERT INTO listing_performance (ipo_id, company_name, listing_date, issue_price, data_source) SELECT id, company_name, listing_date, 108, 'MANUAL' FROM ipos WHERE slug = 'ldq-issue'`);
    expect(await writer()(await candidate('ldq-issue'), quote)).toEqual({ open: true, close: false });
    expect(await stored('ldq-issue')).toMatchObject({ price: 90, open: 90, issue: 108 });
    expect(selectListingDayCandidates([await candidate('ldq-issue')], DAY, 0).map((r) => r.slug)).toEqual(['ldq-issue']);
  });
});
