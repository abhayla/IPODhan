import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';

const sends: Array<{ title: string; body: string }> = [];
vi.mock('../../src/services/owner-notify.js', () => ({
  sendOwnerAlert: async (_s: string, title: string, opts: { body: string }) => {
    sends.push({ title, body: opts.body });
    return { sent: true };
  },
}));

import { getRedisClient } from '@ipodhan/shared';
import { sweepFailedJobs, jobFailureDigestLines } from '../../src/services/job-failure-alerts.js';

/** Requirement 1.14: the failed-run and open-IPO queries against a real Postgres and Redis. SKIPS without a database. */
const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-000000114001';
const CYCLE = '00000000-0000-4000-8000-000000114002';
let pool: Pool;
let db: ReturnType<typeof drizzle>;

async function cleanup(): Promise<void> {
  await db.execute(sql`DELETE FROM scraper_steps WHERE cycle_id = ${CYCLE}::uuid`);
  await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO}::uuid`);
  const redis = getRedisClient();
  const keys = await redis.keys('job-fail:*');
  if (keys.length) await redis.del(...keys);
}

describe.skipIf(!DATABASE_URL)('job failure alerts on a real database', () => {
  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 2, options: '-c timezone=UTC' });
    db = drizzle(pool);
    await cleanup();
    await db.execute(sql`INSERT INTO ipos (id, company_name, slug, category, status, open_date, close_date)
      VALUES (${IPO}::uuid, 'Req114 Open Ltd', 'req114-open-ltd', 'SME', 'OPEN', current_date, current_date + 2)`);
    await db.execute(sql`INSERT INTO scraper_steps (cycle_id, step, status, reason, duration_ms, created_at) VALUES
      (${CYCLE}::uuid, 'job:data', 'failed', 'BSE list not read', 1000, now() - interval '1 hour'),
      (${CYCLE}::uuid, 'job:opening', 'running', 'started', 0, now() - interval '3 hours'),
      (${CYCLE}::uuid, 'job:live', 'running', 'started', 0, now() - interval '5 minutes'),
      (${CYCLE}::uuid, 'job:closed', 'failed', 'exit code 1', 1000, now() - interval '1 hour'),
      (${CYCLE}::uuid, 'job:price', 'ok', NULL, 1000, now() - interval '1 hour')`);
  });

  afterAll(async () => {
    await cleanup();
    await pool.end();
  });

  it('alerts the failed and the dead current-IPO jobs once, and leaves the rest to the digest', async () => {
    await sweepFailedJobs();
    await sweepFailedJobs();
    expect(sends.map((s) => s.title.replace(/^\[.*?\] /, '')).sort()).toEqual(['Data job failed', 'Opening-day check failed']);
    const lines = await jobFailureDigestLines(new Date(Date.now() - 24 * 3_600_000));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('Closed IPO job failed once');
  });
});
