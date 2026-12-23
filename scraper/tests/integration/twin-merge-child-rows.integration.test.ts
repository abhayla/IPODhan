import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { IPORepository } from '@ipodhan/shared';
import { planIdentityTwins, type TwinRow } from '../../src/services/identity-twin-plan.js';
import { applyTwinPairs } from '../../src/services/identity-twin-apply.js';

/**
 * A proven twin (same CIN, same bid dates) merges with its child rows: they move to the survivor, exact duplicates
 * go, and unmerge puts every one back (row E-A36i). The pair is rays-of-belief-ltd (NSE, older) and
 * rays-of-belief-ltd-o: names, CIN, dates, sizes, documents, financials and listing values read from example.com on
 * 23 Dec 2026, with the wrong 74.99 cr already blanked (E-rays-issue-size). The subscription and ipo_details rows are
 * MADE UP: production serves neither publicly.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const [NSE, AGG] = ['00000000-0000-4000-9904-0000000000a1', '00000000-0000-4000-9904-0000000000a2'];
const IDS = [NSE, AGG];
const CHILD = ['subscriptions', 'documents', 'financial_data', 'listing_performance', 'ipo_details'];
const RHP_SHA = '6f9a10442c3bdf6d489802d0c17f94dfdcd3945969f1a7b3cf3404a26c155de2';

let pool: Pool;
let db: Awaited<ReturnType<typeof getTestDb>>;
const redis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [] } as never;
const repo = () => new IPORepository(db as never, redis);

async function cleanup() {
  await pool.query(`DELETE FROM ipo_merge_log WHERE drop_ipo_id = ANY($1::uuid[]) OR keep_ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipo_slug_redirects WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM field_sources WHERE ipo_id = ANY($1::uuid[])`, [IDS]);
  await pool.query(`DELETE FROM ipos WHERE id = ANY($1::uuid[])`, [IDS]);
}

const sub = (ipoId: string, at: string, total: string, qib: string | null) =>
  pool.query(`INSERT INTO subscriptions (ipo_id, timestamp, total_subscription, qib_subscription) VALUES ($1, $2, $3, $4)`, [ipoId, at, total, qib]);

async function seed(overrides: { nseClose?: string } = {}) {
  await cleanup();
  await pool.query(
    `INSERT INTO ipos (id, company_name, slug, offering_type, segment, status, open_date, close_date, listing_date, cin, symbol, issue_size, lot_size, price_range_min, price_range_max, registrar, created_at)
     VALUES ($1, 'Rays of Belief Limited- For Profit Social Enterprise', 't-rays-ltd', 'IPO', 'MAINBOARD', 'LISTED', '2026-09-01', $3, '2026-09-08', 'U85110DL2017PLC322623', 'T-MOMSB', NULL, 62, 227, 239, 'Kfin Technologies Limited', '2026-08-20T14:55:04Z'),
            ($2, 'Rays of Belief Ltd.', 't-rays-ltd-o', 'IPO', 'MAINBOARD', 'LISTED', '2026-09-01', '2026-09-03', '2026-09-08', 'U85110DL2017PLC322623', NULL, 1250000000, 62, 227, 239, 'Kfin Technologies Ltd.', '2026-09-01T00:30:29Z')`,
    [NSE, AGG, overrides.nseClose ?? '2026-09-03']
  );
  await pool.query(
    `INSERT INTO documents (ipo_id, type, title, url, sha256, exchange) VALUES
       ($1, 'RHP', 'MOMSBELIEF — Red Herring Prospectus', 'https://nsearchives.nseindia.com/content/ipo/RHP_MOMSBELIEF.zip#t', $3, 'NSE'),
       ($2, 'RHP', 'Rays of Belief Limited - RHP', 'https://www.sebi.gov.in/sebi_data/attachdocs/aug-2026/1787198534534.pdf#t', $3, 'SEBI')`,
    [NSE, AGG, RHP_SHA]
  );
  await pool.query(`INSERT INTO financial_data (ipo_id, net_worth, total_income_fy2023, total_income_fy2024) VALUES ($1, 12102.08, NULL, 30.76), ($2, 12102.08, 22.27, 30.76)`, IDS);
  await pool.query(
    `INSERT INTO listing_performance (ipo_id, symbol, company_name, listing_date, listing_price, issue_price, current_price) VALUES
       ($1, 'MOMSBELIEF', 'Rays of Belief Limited- For Profit Social Enterprise', '2026-09-08', 228.25, 239, 291.10),
       ($2, 'MOMSBELIEF', 'Rays of Belief Ltd.', '2026-09-08', 228.25, 239, 290.75)`,
    IDS
  );
  // made up
  await pool.query(`INSERT INTO ipo_details (ipo_id, fresh_issue, data_source) VALUES ($1, 1250000000, 'DRHP')`, [NSE]);
  await sub(NSE, '2026-09-01T11:30:00', '0.40', null); // only here
  await sub(NSE, '2026-09-02T11:30:00', '1.10', '0.50'); // exact duplicate of the survivor's
  await sub(NSE, '2026-09-03T11:30:00', '3.00', '2.00'); // same time, fills the survivor's blank QIB
  await sub(AGG, '2026-09-02T11:30:00', '1.10', '0.50');
  await sub(AGG, '2026-09-03T11:30:00', '3.00', null);
}

const snapshot = async () => {
  const out: Record<string, unknown[]> = {};
  for (const t of CHILD) {
    out[t] = (await pool.query(`SELECT to_jsonb(t.*) AS r FROM ${t} t WHERE ipo_id = ANY($1::uuid[]) ORDER BY ipo_id, id`, [IDS])).rows.map((x) => x.r);
  }
  return out;
};
const count = async (t: string, id: string) => (await pool.query(`SELECT count(*)::int n FROM ${t} WHERE ipo_id = $1`, [id])).rows[0].n as number;

async function sweep() {
  const rows = (
    await pool.query(
      `SELECT id, slug, cin, isin, status, segment, offering_type AS "offeringType", open_date::text AS "openDate", close_date::text AS "closeDate",
              issue_size AS "issueSize", lot_size AS "lotSize", price_range_max AS "priceRangeMax", registrar, created_at AS "createdAt", false AS "writeBlocked"
       FROM ipos WHERE id = ANY($1::uuid[])`,
      [IDS]
    )
  ).rows as TwinRow[];
  const subs = new Map<string, number>(await Promise.all(IDS.map(async (id) => [id, await count('subscriptions', id)] as [string, number])));
  const plan = planIdentityTwins(rows, subs);
  const out = await applyTwinPairs(plan.pairs, { repo: repo() as never, notify: () => {}, mergedBy: 'child.test', allowProd: false });
  return { plan, out };
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  db = await getTestDb();
  pool = (db as unknown as { $client: Pool }).$client;
});
afterAll(async () => {
  if (!pool) return;
  await cleanup();
  await cleanupTestDb();
});

describe.skipIf(!DATABASE_URL)('a proven twin merges with its child rows (E-A36i)', () => {
  it('moves them to the survivor on the older link, drops duplicates, and unmerge restores every row', async () => {
    await seed();
    const before = await snapshot();
    const { out } = await sweep();
    expect(out.map((o) => [o.result, o.detail])).toEqual([['MERGED', 'merged']]);
    expect((await pool.query(`SELECT slug FROM ipos WHERE id = $1`, [AGG])).rows[0].slug).toBe('t-rays-ltd');
    expect(await count('documents', AGG)).toBe(2);
    expect(await count('ipo_details', AGG)).toBe(1);
    expect(await count('financial_data', AGG)).toBe(1);
    expect(await count('listing_performance', AGG)).toBe(1);
    const subs = await pool.query(`SELECT total_subscription AS t, qib_subscription AS q FROM subscriptions WHERE ipo_id = $1 ORDER BY timestamp`, [AGG]);
    expect(subs.rows).toEqual([{ t: '0.40', q: null }, { t: '1.10', q: '0.50' }, { t: '3.00', q: '2.00' }]);

    const id = (await pool.query(`SELECT id FROM ipo_merge_log WHERE drop_ipo_id = $1 AND unmerged_at IS NULL`, [NSE])).rows[0].id;
    await repo().unmergeDuplicate(id, { apply: true, unmergedBy: 'child.test' });
    expect(await snapshot()).toEqual(before);
  });

  it('holds when the two sets disagree for one time and category, and writes nothing', async () => {
    await seed();
    await sub(NSE, '2026-09-03T17:00:00', '9.00', null);
    await sub(AGG, '2026-09-03T17:00:00', '7.00', null);
    const before = await snapshot();
    const { out } = await sweep();
    expect(out[0].result).toBe('REFUSED');
    expect(out[0].detail).toContain('subscriptions');
    expect(out[0].detail).toContain('total_subscription');
    expect(await snapshot()).toEqual(before);
    expect(await count('subscriptions', NSE)).toBe(4);
  });

  it('still holds when the bid dates differ (two issues)', async () => {
    await seed({ nseClose: '2026-09-04' });
    const { out } = await sweep();
    expect(out[0].result).toBe('SKIPPED_VERDICT');
    expect(out[0].detail).toContain('HOLD');
    expect(await count('subscriptions', NSE)).toBe(3);
  });
  const anchor = (ipoId: string, total: string) =>
    pool.query(`INSERT INTO anchor_investors (ipo_id, bid_date, total_shares_offered, total_amount_raised, anchor_investors_count, investor_list, lock_in_50_percent_date, lock_in_remaining_date) VALUES ($1, '2026-08-31', 100, $2, 1, '[]', '2026-10-01', '2026-12-01')`, [ipoId, total]);
  const waca = (ipoId: string, value: string) =>
    pool.query(`INSERT INTO promoter_acquisition_ranges (ipo_id, period, waca) VALUES ($1, '1Y', $2)`, [ipoId, value]);

  it.each([
    ['anchor_investors', async () => { await anchor(NSE, '1000'); await anchor(AGG, '2000'); }],
    ['promoter_acquisition_ranges', async () => { await waca(NSE, '10'); await waca(AGG, '99'); }],
  ])('refuses when the two %s rows disagree, and writes nothing', async (table, arrange) => {
    await seed();
    await arrange();
    const { out } = await sweep();
    expect(out[0].result).toBe('REFUSED');
    expect(out[0].detail).toContain(table);
    expect(await count(table, NSE)).toBe(1);
    expect(await count(table, AGG)).toBe(1);
  });

  it('two dropped rows filling one survivor row still unmerge', async () => {
    await seed();
    await sub(NSE, '2026-09-03T17:00:00', '5.00', '4.00');
    await pool.query(`INSERT INTO subscriptions (ipo_id, timestamp, total_subscription, nii_subscription) VALUES ($1, '2026-09-03T17:00:00', '5.00', '6.00')`, [NSE]);
    await sub(AGG, '2026-09-03T17:00:00', '5.00', null);
    const before = await snapshot();
    const { out } = await sweep();
    expect(out[0].result).toBe('MERGED');
    const id = (await pool.query(`SELECT id FROM ipo_merge_log WHERE drop_ipo_id = $1 AND unmerged_at IS NULL`, [NSE])).rows[0].id;
    await repo().unmergeDuplicate(id, { apply: true, unmergedBy: 'child.test' });
    expect(await snapshot()).toEqual(before);
  });
});
