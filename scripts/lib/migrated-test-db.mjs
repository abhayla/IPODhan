// Was this test database built by the migrations? Schema drift cannot answer
// that: `drizzle-kit push` matches schema.ts but lacks columns only migrations
// create (ipos.category), so seeded tests fail for reasons no product code has.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const JOURNAL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'drizzle', 'migrations', 'meta', '_journal.json');

/** PURE. `applied` is the ledger's created_at values, or null when there is no ledger. Returns a refusal or null. */
export function describeUnmigrated(entries, applied) {
  const done = new Set((applied ?? []).map(String));
  const missing = entries.filter((e) => !done.has(String(e.when)));
  if (missing.length === 0) return null;
  const names = missing.slice(0, 5).map((e) => e.tag).join(', ');
  return (
    `This test database was not fully built by the migrations: ${missing.length} of ${entries.length} migrations ` +
    `are not recorded in drizzle.__drizzle_migrations (first: ${names}). Recreate it empty, then run ` +
    '`npm run db:migrate` in web/ with DATABASE_URL pointing at it. Never `drizzle-kit push`.'
  );
}

/** Reads the ledger of `connection` (a pg client config). An unreachable database returns null: the tests report that themselves. */
export async function checkTestDbMigrated(connection) {
  // Imported here so this module's importers load pg only when the check runs.
  const { createUtcPool } = await import('./pg-utc.mjs');
  const pool = createUtcPool({ ...connection, max: 1, connectionTimeoutMillis: 5000 });
  let client;
  try {
    client = await pool.connect();
  } catch {
    await pool.end();
    return null;
  }
  try {
    const entries = JSON.parse(readFileSync(JOURNAL, 'utf8')).entries;
    const { rows: found } = await client.query("SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present");
    if (!found[0].present) return describeUnmigrated(entries, null);
    const { rows } = await client.query('SELECT created_at FROM drizzle.__drizzle_migrations');
    return describeUnmigrated(entries, rows.map((r) => r.created_at));
  } finally {
    client.release();
    await pool.end();
  }
}
