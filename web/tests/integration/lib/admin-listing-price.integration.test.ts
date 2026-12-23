/**
 * E-listing-price-followups W1/W2: an admin's listing price is what a reader is served, and the gain beside it is
 * worked from that figure. Real admin writer and real listing-day step on ipodhan_test, row read back after.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createUtcPool } from '../../../../scripts/lib/pg-utc.mjs';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { readAdminFieldVersion, writeAdminFieldValue } from '@ipodhan/shared/services/admin-field-write';
import { servedListingDay } from '@ipodhan/shared/utils/listing-day';

const DATABASE_URL = process.env.DATABASE_URL;
const IDS = ['00000000-0000-4000-9024-000000000001', '00000000-0000-4000-9024-000000000002'] as const;
const ACTOR = { name: 'lp-followups-test', adminId: '00000000-0000-4000-9024-0000000000aa' };

describe.skipIf(!DATABASE_URL)('admin listing price', () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  const row = async (ipoId: string) =>
    (await db.select().from(schema.listingPerformance).where(eq(schema.listingPerformance.ipoId, ipoId)))[0];
  const save = async (ipoId: string, value: number | null) => {
    return writeAdminFieldValue(db as never, {
      ipoId, tableName: 'listing_performance', fieldName: 'listingPrice', value,
      mode: { kind: 'typed', sourceNote: 'BSE notice' },
      ...(value === null ? { empty: { reason: 'wrong figure' } } : {}),
      expectedVersion: (await readAdminFieldVersion(db as never, ipoId, 'listing_performance', 'listingPrice'))!.version,
      actor: ACTOR, entryPoint: 'lp-followups-test',
    } as never);
  };
  async function cleanup() {
    for (const id of IDS) {
      await db.delete(schema.auditLogs).where(eq(schema.auditLogs.ipoId, id));
      await db.delete(schema.ipos).where(eq(schema.ipos.id, id));
    }
  }

  beforeAll(async () => {
    pool = createUtcPool({ connectionString: DATABASE_URL, max: 4 });
    const { rows } = await pool.query('select current_database() as d');
    if (rows[0].d !== 'ipodhan_test') throw new Error(`Refusing to run against ${rows[0].d}`);
    db = drizzle(pool, { schema });
    await cleanup();
    for (const [i, id] of IDS.entries()) {
      await db.execute(sql`INSERT INTO ipos (id, company_name, slug, offering_type, segment, category, status, sector, listing_date)
        VALUES (${id}::uuid, ${`LP Followups Probe ${i} Ltd`}, ${`lp-followups-probe-${i}`}, 'IPO', 'MAINBOARD', 'MAINBOARD', 'LISTED', 'Probe', '2026-12-17')`);
    }
    // 0: a scraper row backed by the exchange file (open 175.10, close 193, issue 179).
    await db.execute(sql`INSERT INTO listing_performance (ipo_id, company_name, listing_date, listing_price, issue_price,
        listing_gain_percent, listing_open_price, listing_close_price, data_source)
      VALUES (${IDS[0]}::uuid, 'LP Followups Probe 0 Ltd', '2026-12-17', 175.10, 179, -2.18, 175.10, 193, 'SCRAPER')`);
    // 1: no exchange file read yet.
    await db.execute(sql`INSERT INTO listing_performance (ipo_id, company_name, listing_date, issue_price, data_source)
      VALUES (${IDS[1]}::uuid, 'LP Followups Probe 1 Ltd', '2026-12-17', 179, 'SCRAPER')`);
  }, 60000);

  afterAll(async () => {
    if (!db) return;
    await cleanup();
    await pool.end();
  }, 60000);

  it('W1: a price typed where there is no opening price is served, with its gain', async () => {
    expect((await save(IDS[1], 198)).kind).toBe('OK');
    expect(servedListingDay(await row(IDS[1]))).toMatchObject({ listingPrice: 198, listingGainPercent: '10.61' });
  });

  it('W2: a price typed over the exchange figure takes the gain with it', async () => {
    expect((await save(IDS[0], 200)).kind).toBe('OK');
    expect(servedListingDay(await row(IDS[0]))).toMatchObject({ listingPrice: 200, listingOpenPrice: '200.00', listingGainPercent: '11.73' });
  });

  it('a corrected issue price moves the gain of the typed figure', async () => {
    const version = (await readAdminFieldVersion(db as never, IDS[1], 'listing_performance', 'issuePrice'))!.version;
    const saved = await writeAdminFieldValue(db as never, {
      ipoId: IDS[1], tableName: 'listing_performance', fieldName: 'issuePrice', value: 180,
      mode: { kind: 'typed', sourceNote: 'prospectus' }, expectedVersion: version, actor: ACTOR, entryPoint: 'lp-followups-test',
    } as never);
    expect(saved.kind).toBe('OK');
    expect(await row(IDS[1])).toMatchObject({ listingGainPercent: '10.00' });
  });

  it('"protect as shown" on the report day-1 close is refused: no reader is shown it', async () => {
    await db.execute(sql`UPDATE listing_performance SET listing_price = 193, listing_open_price = NULL, listing_gain_percent = 7.82 WHERE ipo_id = ${IDS[1]}::uuid`);
    const saved = await writeAdminFieldValue(db as never, {
      ipoId: IDS[1], tableName: 'listing_performance', fieldName: 'listingPrice', mode: { kind: 'holdShown' },
      expectedVersion: (await readAdminFieldVersion(db as never, IDS[1], 'listing_performance', 'listingPrice'))!.version,
      actor: ACTOR, entryPoint: 'lp-followups-test',
    } as never);
    expect(saved.kind).toBe('INVALID');
    expect((await row(IDS[1])).listingOpenPrice).toBeNull();
  });

  it('emptying the price blanks the gain and holds the opening price against the daily-file step', async () => {
    expect((await save(IDS[0], null)).kind).toBe('OK');
    expect(await row(IDS[0])).toMatchObject({ listingPrice: null, listingOpenPrice: null, listingGainPercent: null });
    const holds = await db.select().from(schema.fieldProtectionMetadata).where(eq(schema.fieldProtectionMetadata.ipoId, IDS[0]));
    expect(holds.map((h) => h.fieldName).sort()).toEqual(['listingOpenPrice', 'listingPrice']);
  });
});
