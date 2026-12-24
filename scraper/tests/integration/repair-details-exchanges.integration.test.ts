import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { applyDetailsExchangesRepair, findTwoBoardDetailRows } from '../../src/services/details-exchanges-repair';

/**
 * Row E-ipo-details-exchanges-both on real Postgres: the column has no default, the class query and the write. Run:
 * DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/repair-details-exchanges.integration.test.ts
 */
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (t: ReturnType<typeof sql>) => ((await db.execute(t)) as { rows: any[] }).rows;
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'xde-%'`);

async function seed(slug: string, listing: string) {
  const id = (await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, segment, listing_exchanges)
    VALUES (${slug}, ${slug}, 'LISTED', 'IPO', 'SME', ${listing}::jsonb) RETURNING id`))[0].id as string;
  await q(sql`INSERT INTO ipo_details (ipo_id, data_source, exchanges) VALUES (${id}, 'DRHP', ARRAY['NSE','BSE'])`);
  return id;
}
const details = (slug: string) => q(sql`SELECT d.exchanges FROM ipo_details d JOIN ipos i ON i.id = d.ipo_id WHERE i.slug = ${slug}`);

describe.skipIf(!process.env.DATABASE_URL)('ipo_details.exchanges repair on real Postgres', () => {
  beforeAll(async () => { db = await getTestDb(); await cleanup(); });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('a new ipo_details row claims no board (the column default is gone)', async () => {
    const id = (await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type) VALUES ('xde-new', 'xde-new', 'UPCOMING', 'IPO') RETURNING id`))[0].id;
    await q(sql`INSERT INTO ipo_details (ipo_id, data_source) VALUES (${id}, 'DRHP')`);
    expect(await details('xde-new')).toEqual([{ exchanges: null }]);
  });

  it('matches the listing exchange, blanks when unknown, and leaves a held row', async () => {
    const one = await seed('xde-one', '["BSE"]');
    const none = await seed('xde-unknown', '[]');
    const held = await seed('xde-held', '["BSE"]');
    await q(sql`INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected) VALUES (${held}, 'ipo_details', 'exchanges', true)`);
    expect((await findTwoBoardDetailRows(db as never)).filter((r) => r.slug.startsWith('xde-'))).toHaveLength(3);
    expect(await applyDetailsExchangesRepair(db as never, one)).toBe('WRITTEN');
    expect(await applyDetailsExchangesRepair(db as never, none)).toBe('WRITTEN');
    expect(await applyDetailsExchangesRepair(db as never, held)).toBe('HELD');
    expect(await applyDetailsExchangesRepair(db as never, one)).toBe('UNCHANGED');
    expect(await details('xde-one')).toEqual([{ exchanges: ['BSE'] }]);
    expect(await details('xde-unknown')).toEqual([{ exchanges: null }]);
    expect(await details('xde-held')).toEqual([{ exchanges: ['NSE', 'BSE'] }]);
  });
});
