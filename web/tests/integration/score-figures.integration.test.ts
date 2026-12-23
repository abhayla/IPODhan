/**
 * E-score-inputs-missing: the score is worked out from the rows the IPO page reads (statements, financial_data,
 * subscriptions), loaded in a fixed number of queries. Runs on ipodhan_test only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { loadCurrentScore, loadCurrentScores } from '@/lib/services/ipo-current-score';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const DATABASE_URL = process.env.DATABASE_URL;
const ID = '00000000-0000-4000-9291-000000000001';
const BARE = '00000000-0000-4000-9291-000000000002';

describe.skipIf(!DATABASE_URL)('score inputs read from the rows the page shows', () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const cleanup = () => db.execute(sql`DELETE FROM ipos WHERE id IN (${ID}::uuid, ${BARE}::uuid)`);

  beforeAll(async () => {
    pool = createUtcPool({ connectionString: DATABASE_URL, max: 2 });
    const { rows } = await pool.query('select current_database() as d');
    if (rows[0].d !== 'ipodhan_test') throw new Error(`Refusing to run against ${rows[0].d}`);
    db = drizzle(pool, { schema });
    await cleanup();
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, offering_type, segment, category, status, open_date, close_date, price_range_max, issue_size)
      VALUES
        (${ID}::uuid, 'Score Probe Ltd', 'score-probe-ltd', 'IPO', 'MAINBOARD', 'MAINBOARD', 'CLOSED', '2026-01-05', '2026-01-07', 200, 3000000000),
        (${BARE}::uuid, 'Score Bare Ltd', 'score-bare-ltd', 'IPO', 'MAINBOARD', 'MAINBOARD', 'CLOSED', '2026-01-05', '2026-01-07', 200, 3000000000)`);
    await db.execute(sql`INSERT INTO financial_data (ipo_id, roe, pe_ratio, kpi_periods)
      VALUES (${ID}::uuid, 18, 999, '{"roe":{"fy":2025,"v":18}}'::jsonb)`);
    await db.execute(sql`
      INSERT INTO financial_statements (ipo_id, fiscal_year, basis, unit, revenue, pat, eps_diluted)
      VALUES (${ID}::uuid, 2024, 'RESTATED', 'MILLION', 2000, 150, 6), (${ID}::uuid, 2025, 'RESTATED', 'MILLION', 2600, 300, 10)`);
    // A statement ROE with no current document read behind it: it neither prints nor scores.
    await db.execute(sql`UPDATE financial_statements SET roe = 40, period_end = '2025-03-31' WHERE ipo_id = ${ID}::uuid AND fiscal_year = 2025`);
    await db.execute(sql`
      INSERT INTO subscriptions (ipo_id, timestamp, total_subscription, qib_subscription, retail_subscription, nii_subscription)
      VALUES (${ID}::uuid, '2026-01-07 12:00:00', 12, 11, 5, 5)`);
  });

  afterAll(async () => {
    await cleanup();
    await pool.end();
  });

  it('scores from the statements and the computed P/E, not the stored one', async () => {
    const result = await loadCurrentScore(db as never, ID);
    expect(result?.missing).toEqual([]);
    expect(result?.components?.breakdown).toMatchObject({ revenueGrowth: 30, roe: 18, peValuation: 0 });
  });

  it('a list call scores only the IPO that holds every input', async () => {
    const scores = await loadCurrentScores(db as never, [ID, BARE]);
    expect([...scores.keys()]).toEqual([ID]);
  });
});
