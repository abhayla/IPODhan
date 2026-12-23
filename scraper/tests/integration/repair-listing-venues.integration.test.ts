import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { applyListingVenueRepair, findTwoVenueRows } from '../../src/services/listing-venue-repair';

/**
 * Row E-nse-listed-flag-wrong on real Postgres: the class query and the write. Run:
 * DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/repair-listing-venues.integration.test.ts
 */
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (t: ReturnType<typeof sql>) => ((await db.execute(t)) as { rows: any[] }).rows;
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'xlv-%'`);
const redis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] };

async function seed(slug: string, exchanges: string, status = 'LISTED') {
  const id = (await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, segment, listing_exchanges, listing_date)
    VALUES (${slug}, ${slug}, ${status}, 'IPO', 'SME', ${exchanges}::jsonb, '2026-09-08') RETURNING id`))[0].id as string;
  await q(sql`INSERT INTO ipo_details (ipo_id, data_source, exchanges) VALUES (${id}, 'DRHP', ARRAY(SELECT jsonb_array_elements_text(${exchanges}::jsonb)))`);
  return id;
}
const mine = async () => (await findTwoVenueRows(db as never)).filter((r) => r.slug.startsWith('xlv-'));
const state = (slug: string) => q(sql`SELECT i.listing_exchanges AS stored, d.exchanges AS details, f.source::text AS source
  FROM ipos i JOIN ipo_details d ON d.ipo_id = i.id
  LEFT JOIN field_sources f ON f.ipo_id = i.id AND f.field_name = 'listingExchanges' WHERE i.slug = ${slug}`);

describe.skipIf(!process.env.DATABASE_URL)('listing venue repair on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    await seed('xlv-one-board', '["NSE","BSE"]');
    await seed('xlv-neither', '["NSE","BSE"]');
    await seed('xlv-single', '["BSE"]');
    await seed('xlv-open', '["NSE","BSE"]', 'OPEN');
  });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('narrows or empties the listed two-exchange rows, mirrors ipo_details, and refuses a stale plan', async () => {
    const rows = await mine();
    expect(rows.map((r) => r.slug)).toEqual(['xlv-neither', 'xlv-one-board']);
    const [neither, one] = rows;
    expect(await applyListingVenueRepair(db as never, redis as never, one, ['BSE'])).toBe('WRITTEN');
    expect(await applyListingVenueRepair(db as never, redis as never, neither, [])).toBe('WRITTEN');
    await expect(applyListingVenueRepair(db as never, redis as never, one, ['NSE'])).rejects.toThrow(); // and rolls back: the state below still says BSE
    expect(await state('xlv-one-board')).toEqual([{ stored: ['BSE'], details: ['BSE'], source: 'BSE' }]);
    expect(await state('xlv-neither')).toEqual([{ stored: [], details: [], source: null }]);
    expect(await mine()).toEqual([]);
  });

  it.each([
    ['ipos', 'listingExchanges', 'xlv-held-ipos'],
    ['ipo_details', 'exchanges', 'xlv-held-details'],
  ])('changes nothing when the admin holds %s.%s', async (table, field, slug) => {
    const id = await seed(slug, '["NSE","BSE"]');
    await q(sql`INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected) VALUES (${id}, ${table}, ${field}, true)`);
    await q(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, updated_by)
      VALUES (${id}, 'ipos', '', 'listingExchanges', 'ADMIN', 100, 'seed')`);
    const row = (await mine()).find((r) => r.slug === slug)!;
    expect(await applyListingVenueRepair(db as never, redis as never, row, ['BSE'])).toBe('HELD');
    expect(await state(slug)).toEqual([{ stored: ['NSE', 'BSE'], details: ['NSE', 'BSE'], source: 'ADMIN' }]);
  });
});
