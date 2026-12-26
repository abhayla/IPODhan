// implements: E-sme-sub-zero, "latest reading" is the one the page shows, on real Postgres.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import * as schema from '../../../packages/shared/src/db/schema';
import { loadReadings, planZeroRepair, selectCells } from '../../scripts/repair-unread-category-zero';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const pool = createUtcPool({ ...resolveTestPoolTarget(), max: 3 });
const IPO_ID = '00000000-0000-4000-8000-0000000e5b00';

describe.skipIf(!process.env.DATABASE_URL)('0.00 repair: the latest reading on real Postgres', () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const clear = () => db.delete(schema.ipos).where(eq(schema.ipos.id, IPO_ID));

  beforeAll(async () => {
    const { rows } = await pool.query('select current_database()');
    if (rows[0].current_database !== 'ipodhan_test') throw new Error(`Refusing: connected to ${rows[0].current_database}`);
    db = drizzle(pool, { schema });
    await clear();
    await db.insert(schema.ipos).values({
      id: IPO_ID, companyName: 'Zero Repair Test Ltd', slug: 'zero-repair-latest-test', segment: 'SME', offeringType: 'IPO',
      status: 'CLOSED', closeDate: '2026-12-17', listingExchanges: ['NSE'],
    } as never);
    const zeros = { qibSubscription: '0.00', niiSubscription: '0.00', retailSubscription: '0.00', scope: 'NSE_ONLY' };
    await db.insert(schema.subscriptions).values([
      { ipoId: IPO_ID, timestamp: new Date('2026-12-17T10:00:00Z'), totalSubscription: '2.50', ...zeros },
      // Later and empty: total 0, no bids. The page never shows it.
      { ipoId: IPO_ID, timestamp: new Date('2026-12-17T12:00:00Z'), totalSubscription: '0.00', ...zeros },
    ] as never);
  });
  afterAll(async () => {
    await clear();
    await pool.end();
  });

  it('marks the reading the page shows, not a later empty one', async () => {
    const rows = (await loadReadings(db as never)).filter((r) => r.ipoId === IPO_ID);
    expect(rows.map((r) => [r.total_subscription, r.shown])).toEqual([['2.50', true], ['0.00', false]]);
    const latest = selectCells(planZeroRepair(rows), { latestOnly: true });
    expect(latest.map((c) => [c.column, c.action])).toEqual([['qib_subscription', 'blank'], ['nii_subscription', 'blank'], ['retail_subscription', 'blank']]);
  });
});
