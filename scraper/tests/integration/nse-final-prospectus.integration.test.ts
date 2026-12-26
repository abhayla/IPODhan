// implements: OD-370 — which IPOs NSE is asked for a final prospectus, on real Postgres.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { inArray, sql } from 'drizzle-orm';
// Relative imports, not the `@ipodhan/shared` alias (see rhp-promoters-peers-persist.integration.test.ts).
import * as schema from '../../../packages/shared/src/db/schema';
import { NSE_FINAL_MISSING_SQL } from '../../src/services/nse-final-prospectus.js';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const DATABASE_URL = process.env.DATABASE_URL;
const pool = createUtcPool({ ...resolveTestPoolTarget(), max: 2 });
const id = (n: number) => `00000000-0000-4000-8000-00000d37000${n}`;
const IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id);

describe.skipIf(!DATABASE_URL)('OD-370 queue on real Postgres', () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const clear = () => db.delete(schema.ipos).where(inArray(schema.ipos.id, IDS));
  const ipo = (n: number, status: string, segment: string, closedDaysAgo: number, isin: string | null) =>
    db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, status, segment, offering_type, isin, close_date, listing_date)
      VALUES (${id(n)}, ${`OD370 Test ${n}`}, ${`od370-test-${n}`}, ${status}, ${segment}, 'IPO', ${isin},
              CURRENT_DATE - ${closedDaysAgo}::int,
              CASE WHEN ${status} = 'LISTED' THEN CURRENT_DATE - ${closedDaysAgo}::int + 3 END)`);
  const prospectus = (n: number, url: string) =>
    db.insert(schema.documents).values({ ipoId: id(n), type: 'PROSPECTUS', title: 't', url, exchange: 'NSE' });

  beforeAll(() => {
    db = drizzle(pool, { schema });
  });
  beforeEach(clear);
  afterAll(async () => {
    await clear();
    await pool.end();
  });

  it('takes mainboard IPOs with an ISIN, closed or listed within 30 days, holding no official prospectus', async () => {
    await ipo(1, 'LISTED', 'MAINBOARD', 10, 'INE000T37001');
    await ipo(2, 'CLOSED', 'MAINBOARD', 2, 'INE000T37002');
    await ipo(3, 'LISTED', 'MAINBOARD', 60, 'INE000T37003'); // long listed
    await ipo(4, 'LISTED', 'SME', 10, 'INE000T37004'); // NSE holds no SME file under this name
    await ipo(5, 'LISTED', 'MAINBOARD', 10, null); // nothing to ask by
    await ipo(6, 'LISTED', 'MAINBOARD', 10, 'INE000T37006');
    await prospectus(6, 'https://nsearchives.nseindia.com/corporate/od370-6.pdf');
    await ipo(7, 'LISTED', 'MAINBOARD', 10, 'INE000T37007');
    await prospectus(7, 'https://www.chittorgarh.net/od370-7.pdf'); // a third-party copy is not the filing

    await ipo(8, 'LISTED', 'MAINBOARD', 10, 'INE000T37008'); // hidden: the purge would never delete its file
    await db.execute(sql`UPDATE ipos SET hidden_at = now() WHERE id = ${id(8)}`);
    await ipo(9, 'LISTED', 'MAINBOARD', 10, 'INE000T37009'); // not an IPO
    await db.execute(sql`UPDATE ipos SET offering_type = 'FPO' WHERE id = ${id(9)}`);

    const rows = (await db.execute(sql.raw(NSE_FINAL_MISSING_SQL))).rows as Array<{ id: string; closeDate: string }>;
    const mine = rows.filter((r) => IDS.includes(r.id));
    expect(mine.map((r) => r.id)).toEqual([id(2), id(1), id(7)]);
    expect(mine[0].closeDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
