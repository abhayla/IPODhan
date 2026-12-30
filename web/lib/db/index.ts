// Load environment variables if running from scripts (not Next.js)
// Next.js automatically loads .env files, but standalone scripts need this
if (typeof window === 'undefined' && !process.env.NEXT_RUNTIME) {
  try {
    const { config } = require('dotenv');
    const { resolve } = require('path');
    config({ path: resolve(process.cwd(), '.env.local') });
  } catch (error) {
    // Dotenv might not be available in all contexts, that's okay
  }
}

import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as sharedSchema from '../../../packages/shared/src/db/schema';
import {
  configureUtcTimestampParsing,
  assertSessionTimezoneUtc,
} from '../../../packages/shared/src/db/timezone-config';

// Read every `timestamp without time zone` value as UTC regardless of process tz (#28).
configureUtcTimestampParsing();

// Lazy initialization: Pool and Drizzle DB are created only when first accessed
// This allows environment variables to be loaded before database connection
let poolInstance: Pool | null = null;
let dbInstance: NodePgDatabase<typeof sharedSchema> | null = null;

/**
 * Resolve the web pool's max/min size from env, with a safe default.
 * Extracted as a pure function (no Pool side effects) so T-242's pool-cap
 * arithmetic (web instances x pool + shared + calendar < 97 usable conns)
 * is unit-testable without opening a real connection.
 */
// A36 (14 Dec 2026): ipodhan_app has a per-ROLE limit of 50 (pg_roles.rolconnlimit, read by
// db-connection-readings.yml) shared by prod web, prod scraper, staging web and staging scraper. The old default
// of 15 per web instance came to 79 at the 08:10 IST data job and prod answered 500 (SQLSTATE 53300).
// 4 web instances x 6 + 2 scrapers x (8 + 2 calendar) = 44, under 50 with room for tunnels and tests.
export const DEFAULT_WEB_POOL_MAX = 6;

export function resolveWebPoolSize(env: NodeJS.ProcessEnv = process.env): { max: number; min: number } {
  const max = parseInt(env.DB_POOL_MAX || String(DEFAULT_WEB_POOL_MAX), 10);
  const min = parseInt(env.DB_POOL_MIN || '2', 10);
  return {
    max: Number.isFinite(max) && max > 0 ? max : DEFAULT_WEB_POOL_MAX,
    min: Number.isFinite(min) && min >= 0 ? min : 2,
  };
}

/**
 * Resolve the pg `ssl` option from DATABASE_SSL (T-242 M3 handoff H6).
 * Default 'off' preserves current Windows-prod behavior (ssl:false) — nothing
 * changes until the env var is set. The DSN's own `sslmode` (T-241 M1) still
 * wins over this when a connectionString is used; this only matters for the
 * discrete DATABASE_HOST branch and for hygiene/explicitness.
 */
export function resolveDatabaseSsl(env: NodeJS.ProcessEnv = process.env): false | { rejectUnauthorized: boolean } {
  const mode = (env.DATABASE_SSL || 'off').toLowerCase();
  if (mode === 'require') {
    return { rejectUnauthorized: false }; // self-signed origin cert (T-241 16-tls.md)
  }
  return false;
}

/**
 * Describe which of DATABASE_HOST/DATABASE_PASSWORD are actually set, from
 * the real env state — never assume both are set just because this function
 * was called (#640 round 1 review).
 */
function describeHostPasswordState(env: NodeJS.ProcessEnv): string {
  const present = [
    env.DATABASE_HOST ? 'DATABASE_HOST' : null,
    env.DATABASE_PASSWORD ? 'DATABASE_PASSWORD' : null,
  ].filter((v): v is string => v !== null);
  if (present.length === 0) return 'neither DATABASE_HOST nor DATABASE_PASSWORD is set';
  if (present.length === 1) return `${present[0]} is set (the other is not)`;
  return `${present.join(' and ')} are set`;
}

/**
 * Resolve the discrete-parameter (DATABASE_HOST-branch) connection fields
 * (#640). Previously `database` defaulted to 'ipodhan' (production) and
 * `user` to 'postgres' (superuser) when DATABASE_NAME/DATABASE_USER were
 * unset — a script or env missing either variable connected to prod as the
 * superuser, silently. Now both are REQUIRED once DATABASE_HOST +
 * DATABASE_PASSWORD select this branch: throws a named error identifying
 * which variable is missing, never defaults.
 */
export function resolveDiscreteDbParams(
  env: NodeJS.ProcessEnv = process.env
): { host: string; port: number; database: string; user: string; password: string } {
  const host = env.DATABASE_HOST as string;
  const password = env.DATABASE_PASSWORD as string;
  const database = env.DATABASE_NAME;
  if (!database) {
    throw new Error(
      `${describeHostPasswordState(env)}, but DATABASE_NAME is missing — refusing to ` +
        "default to the production database name ('ipodhan'). Set DATABASE_NAME explicitly (#640)."
    );
  }
  const user = env.DATABASE_USER;
  if (!user) {
    throw new Error(
      `${describeHostPasswordState(env)}, but DATABASE_USER is missing — refusing to ` +
        "default to the superuser ('postgres'). Set DATABASE_USER explicitly (#640)."
    );
  }
  return {
    host,
    port: parseInt(env.DATABASE_PORT || '5432', 10),
    database,
    user,
    password,
  };
}

/**
 * Get or create the PostgreSQL connection pool
 * Uses lazy initialization to ensure environment variables are loaded first
 */
function getPool(): Pool {
  if (!poolInstance) {
    // Check for environment variables
    const hasEnvVars = !!(process.env.DATABASE_HOST && process.env.DATABASE_PASSWORD);
    if (!hasEnvVars && !process.env.DATABASE_URL) {
      throw new Error(
        'Database configuration missing! Set DATABASE_URL or individual DATABASE_* environment variables.'
      );
    }

    // Create PostgreSQL connection pool
    // Use individual parameters if DATABASE_URL has special characters, otherwise use connectionString
    const { max: poolMax, min: poolMin } = resolveWebPoolSize();
    const ssl = resolveDatabaseSsl();
    poolInstance = new Pool(
      process.env.DATABASE_HOST && process.env.DATABASE_PASSWORD
        ? {
            ...resolveDiscreteDbParams(),
            options: '-c timezone=UTC', // Force session UTC (#28)
            application_name: process.env.name || 'web', // named in the lock guard's log
            // ==================== CONNECTION POOL SIZE (T-242 M3) ====================
            // Env-driven so the Linux deploy's worst-case connection count (web
            // instances x pool + shared + calendar) can be capped under the
            // server's usable max_connections. See T-241 17-required-keys.md
            // (POOL-SIZE P1) + 19-handoffs-m3.md H4. Defaults: DB_POOL_MAX=6 (A36, was 15),
            // DB_POOL_MIN=2 (was a hardcoded max:100/min:5 — 5x oversized for
            // this workload; see PR description for the arithmetic).
            max: poolMax,
            min: poolMin,
            idleTimeoutMillis: 30000, // Close idle connections after 30s
            connectionTimeoutMillis: 5000, // 5s timeout for new connections (reduced from 10s)
            // ==================== QUERY PERFORMANCE ====================
            // Prevent slow queries from blocking the application
            statement_timeout: 10000, // 10s max per query (prevents hanging)
            query_timeout: 10000, // Alternative query timeout (fallback)
            // ==================== CONNECTION HEALTH ====================
            ssl, // DATABASE_SSL=require|off (default off — see resolveDatabaseSsl)
            allowExitOnIdle: false, // Keep pool alive
          }
        : {
            connectionString: process.env.DATABASE_URL,
            options: '-c timezone=UTC', // Force session UTC (#28)
            application_name: process.env.name || 'web', // named in the lock guard's log
            max: poolMax,
            min: poolMin,
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 5000,
            statement_timeout: 10000,
            query_timeout: 10000,
            ssl,
            allowExitOnIdle: false,
          }
    );

    // Handle pool errors
    poolInstance.on('error', (err) => {
      console.error('Unexpected error on idle PostgreSQL client', err);
    });

    // ==================== POOL MONITORING ====================
    // Monitor pool health for performance optimization
    poolInstance.on('connect', () => {
      console.log('[DB Pool] New client connected');
    });

    poolInstance.on('acquire', () => {
      // Uncomment for detailed monitoring:
      // console.log('[DB Pool] Client acquired from pool');
    });

    poolInstance.on('remove', () => {
      console.log('[DB Pool] Client removed from pool');
    });
  }

  return poolInstance;
}

/**
 * Get or create the Drizzle ORM database instance
 * Uses lazy initialization to ensure environment variables are loaded first
 */
function getDb(): NodePgDatabase<typeof sharedSchema> {
  if (!dbInstance) {
    dbInstance = drizzle(getPool(), { schema: sharedSchema });
  }
  return dbInstance;
}

// Export the getter functions
export { getDb, getPool };

// For backward compatibility: export db and pool as getters
// IMPORTANT: Import as `import { db } from '@/lib/db'` will still work
// but the pool/db won't be initialized until first use
export const db = new Proxy({} as NodePgDatabase<typeof sharedSchema>, {
  get(_target, prop) {
    return getDb()[prop as keyof NodePgDatabase<typeof sharedSchema>];
  },
});

export const pool = new Proxy({} as Pool, {
  get(_target, prop) {
    return getPool()[prop as keyof Pool];
  },
});

/**
 * Close the database pool (for graceful shutdown)
 */
export async function closePool(): Promise<void> {
  const currentPool = getPool();
  await currentPool.end();
  // Reset the pool after closing
  poolInstance = null;
  dbInstance = null;
  console.log('✓ PostgreSQL connection pool closed');
}

/**
 * Test database connection
 */
export async function testConnection(): Promise<boolean> {
  try {
    const currentPool = getPool();
    await assertSessionTimezoneUtc(currentPool);
    const client = await currentPool.connect();
    const result = await client.query('SELECT NOW() as current_time');
    client.release();
    console.log('✓ Database connection successful:', result.rows[0].current_time);
    return true;
  } catch (error) {
    console.error('✗ Database connection failed:', error);
    return false;
  }
}

/**
 * Get connection pool statistics for monitoring
 * Use this to monitor pool utilization and detect saturation
 *
 * Monitoring alerts:
 * - Alert if waiting > 5 (indicates pool saturation)
 * - Alert if total approaches max (consider horizontal scaling)
 */
export function getPoolStats() {
  const currentPool = getPool();
  return {
    total: currentPool.totalCount,     // Total connections (active + idle)
    idle: currentPool.idleCount,       // Idle connections available
    waiting: currentPool.waitingCount, // Requests waiting for connection
    max: resolveWebPoolSize().max,     // Maximum pool size (env-driven, see resolveWebPoolSize)
  };
}

// ==================== SCHEMA RE-EXPORTS ====================
// Re-export all tables, enums, and relations from shared schema
// This allows: import { ipos, ipoStatusEnum } from '@/lib/db'

// Re-export everything from shared schema
export * from '../../../packages/shared/src/db/schema';

// Explicit export for extractionLogs (TypeScript workaround for wildcard re-export issue)
export { extractionLogs } from '../../../packages/shared/src/db/schema';

// Also export the namespace for type compatibility
export { sharedSchema as schema };
