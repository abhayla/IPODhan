// Was this test database built by the migrations? Schema drift cannot answer
// that: `drizzle-kit push` matches schema.ts but lacks columns only migrations
// create (ipos.category), so seeded tests fail for reasons no product code has.
// Builtins only: its self-test runs in CI before `npm ci`.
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

/** Reads the ledger through an open pg pool. An unreachable database returns null: the tests report that themselves. */
export async function findUnmigrated(pool) {
  let client;
  try {
    client = await pool.connect();
  } catch (err) {
    console.warn(`migration check skipped, database unreachable: ${err.code ?? ''} ${err.message}`);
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
  }
}
