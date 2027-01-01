// OD-395: is the admin-lock guard really on this database? Run by schema-readings.yml inside the served
// release. SELECT only, in a READ ONLY transaction. Prints one LOCK_GUARD line.
import { pathToFileURL } from 'node:url';

export const GUARDED_TABLES = [
  'ipos', 'ipo_details', 'financial_data', 'listing_performance', 'ipo_financials',
  'ipo_scores', 'documents', 'peer_companies', 'ipo_valuation',
];

/** The tables with row, delete and truncate triggers: the guarded ones and the other admin lists (8.5). */
export const ROW_GUARDED_TABLES = [
  ...GUARDED_TABLES, 'promoters', 'anchor_investors', 'ipo_intermediaries', 'financial_statements', 'ipo_risk_factors',
];

/**
 * Each `<table> (<kind>)` of those triggers that is absent or off. Empty on a database whose migration
 * has not added them yet.
 */
export const MISSING_ROW_TRIGGERS_SQL = `SELECT t.tbl || ' (' || k.kind || ')' AS missing
  FROM unnest(ARRAY[${ROW_GUARDED_TABLES.map((t) => `'${t}'`).join(', ')}]) WITH ORDINALITY t(tbl, o)
 CROSS JOIN unnest(ARRAY['rows', 'delete', 'truncate']) WITH ORDINALITY k(kind, ko)
 WHERE to_regprocedure('public.admin_lock_guard_rows()') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
                    WHERE n.nspname = 'public' AND c.relname = t.tbl AND g.tgname = 'admin_lock_guard_' || k.kind
                      AND g.tgenabled IN ('O', 'A'))
 ORDER BY t.o, k.ko`;

/** `query` runs one SELECT and returns its rows. */
export async function readLockGuard(query) {
  const total = GUARDED_TABLES.length;
  const [{ settings }] = await query(`SELECT to_regclass('public.lock_guard_settings') IS NOT NULL AS settings`);
  if (!settings) {
    return { ok: true, line: `LOCK_GUARD FAIL 0/${total}: not installed yet (the guard migration is not applied to this database)` };
  }
  const triggers = await query(`SELECT c.relname AS tbl, t.tgenabled AS state FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE t.tgname = 'admin_lock_guard' AND NOT t.tgisinternal AND n.nspname = 'public'`);
  const [mode] = await query(`SELECT mode FROM public.lock_guard_settings`);
  const state = new Map(triggers.map((r) => [r.tbl, r.state]));
  const missing = GUARDED_TABLES.filter((t) => !state.has(t));
  // O and A fire for an ordinary session; D is disabled, R fires only for replication.
  const disabled = GUARDED_TABLES.filter((t) => state.has(t) && !['O', 'A'].includes(state.get(t)));
  const on = total - missing.length - disabled.length;
  const listMissing = (await query(MISSING_ROW_TRIGGERS_SQL)).map((r) => r.missing);
  const ok = on === total && mode !== undefined && listMissing.length === 0;
  const detail = [
    `mode=${mode?.mode ?? 'unset'}`,
    missing.length ? `missing: ${missing.join(', ')}` : '',
    disabled.length ? `disabled: ${disabled.join(', ')}` : '',
    listMissing.length ? `list and row triggers missing or off: ${listMissing.join(', ')}` : '',
  ].filter(Boolean).join('; ');
  return { ok, line: `LOCK_GUARD ${ok ? 'PASS' : 'FAIL'} ${on}/${total}: ${detail}` };
}

async function main() {
  const { createUtcPool } = await import('../lib/pg-utc.mjs');
  const pool = createUtcPool({ connectionString: process.env.DATABASE_URL, max: 1 });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '60s'");
    const db = (await client.query('SELECT current_database() AS db')).rows[0].db;
    if (db !== process.env.EXPECT_DB) {
      console.log(`LOCK_GUARD REFUSED: expected database ${process.env.EXPECT_DB}, got ${db}`);
      return 2;
    }
    const { ok, line } = await readLockGuard(async (text) => (await client.query(text)).rows);
    console.log(line);
    await client.query('ROLLBACK');
    return ok ? 0 : 1;
  } catch (err) {
    console.log(`LOCK_GUARD QUERY FAILED: ${err.message} (code ${err.code ?? 'n/a'})`);
    return 1;
  } finally {
    client?.release();
    await pool.end().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
