/**
 * Global integration-test setup (T-279).
 *
 * Runs once, before any `tests/integration/**\/*.test.ts` file, via
 * `vitest.integration.config.ts`'s `setupFiles`. Hard-fails the entire
 * integration run if the resolved DATABASE_URL/DATABASE_HOST/REDIS_URL look
 * like production or staging -- see `tests/helpers/db-safety-guard.ts` for
 * the detection logic and GitHub #163, the incident this guard exists to
 * stop.
 *
 * Previously this workspace had NO such guard: `scraper/.env` (the LIVE
 * runtime env) points DATABASE_HOST/DATABASE_URL at the production Postgres
 * host, and the config loaded that file directly via a bare
 * `dotenv.config()`. Wiring this guard into `setupFiles` (and pointing the
 * config at a separate `.env.test` file -- see vitest.integration.config.ts)
 * means every integration test file is covered automatically, with no
 * per-file opt-in required.
 *
 * If this guard just refused you: `.env.test` is gitignored, so every fresh
 * worktree lacks it. Do not point it at a throwaway/local Postgres -- the
 * only sanctioned target (and the .env.test template) is documented in
 * docs/ops/prod-ops-recipes.md, section 12 "Integration tests: the only
 * sanctioned target" (issue #690).
 */
import { assertSafeIntegrationTargets, resolveTestPoolTarget } from './tests/helpers/db-safety-guard';
import { checkTestDbMigrated } from '../scripts/lib/migrated-test-db.mjs';

assertSafeIntegrationTargets('vitest.integration.setup.ts (global guard)');

// `npx vitest` skips the npm `pretest:integration` hook, so the migration check
// runs here too: on a database built any other way the tests fail for reasons
// that say nothing about the code.
const { host, port, database, user, password } = resolveTestPoolTarget();
const unmigrated = await checkTestDbMigrated({ host, port, database, user, password });
if (unmigrated && process.env.IPODHAN_ACCEPT_TEST_DB_DRIFT !== '1') throw new Error(unmigrated);
