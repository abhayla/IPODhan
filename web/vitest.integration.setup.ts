/**
 * Global integration-test setup (T-275).
 *
 * Runs once, before any `*.integration.test.ts` file, via
 * `vitest.integration.config.ts`'s `setupFiles`. Hard-fails the entire
 * integration run if the resolved DATABASE_URL/REDIS_URL look like
 * production or staging -- see `tests/helpers/db-safety-guard.ts` for the
 * detection logic and the T-265/T-275 incidents this guard exists to stop.
 *
 * Previously this check was opt-in per test file (only 2 of 42 integration
 * suites called it), so the other 40 had no protection at all. Wiring it
 * here means every integration test is covered automatically.
 */
import { assertSafeIntegrationTargets } from './tests/helpers/db-safety-guard';
import { findUnmigrated } from '../scripts/lib/migrated-test-db.mjs';
import { createUtcPool } from '../scripts/lib/pg-utc.mjs';

assertSafeIntegrationTargets('vitest.integration.setup.ts (global guard)');

// A `drizzle-kit push` database passes the schema drift pretest but lacks
// columns only migrations create, so seeded tests would fail for no code reason.
if (process.env.DATABASE_URL) {
  const pool = createUtcPool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  const unmigrated = await findUnmigrated(pool);
  await pool.end();
  if (unmigrated && process.env.IPODHAN_ACCEPT_TEST_DB_DRIFT !== '1') throw new Error(unmigrated);
}
