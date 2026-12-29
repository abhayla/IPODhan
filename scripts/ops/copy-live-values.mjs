#!/usr/bin/env node
/**
 * Copies the live site's IPO values into the TEST site's database (row E-full-day-test-tools, for the W1-21 full-day
 * test). Driven by scripts/ops/staging-test-tools.sh, which also refuses on a release hold or a running data job.
 *
 *   node scripts/ops/copy-live-values.mjs copy <work-dir>       # LIVE_DATABASE_URL + TEST_DATABASE_URL
 *   node scripts/ops/copy-live-values.mjs restore <backup-dir>  # TEST_DATABASE_URL only
 *
 * Live is read through a read-only session in one snapshot and can never be written. The only write target must report
 * current_database() = ipodhan_staging. The load is ONE transaction: any failure leaves the test site as it was.
 * <work-dir>/backup holds the test site's rows from before the load. PG_FROM = a package.json that resolves `pg`.
 */
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { createReadStream, createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

export const LIVE_DB = 'ipodhan';
export const TEST_DB = 'ipodhan_staging';

/** IPO data: replaced on the test site by the live rows. */
export const COPY_TABLES = [
  'registrars', 'ipos', 'market_holidays', 'subscriptions', 'ipo_demand_graph', 'financial_data', 'ipo_financials',
  'financial_statements', 'ipo_valuation', 'documents', 'document_extraction_attempts', 'document_pages',
  'document_field_states', 'document_field_receipts', 'document_fetch_state', 'listing_performance',
  'listing_daily_closes', 'peer_companies', 'ipo_reviews', 'ipo_scores', 'ipo_details', 'field_protection_metadata',
  'anchor_investors', 'field_sources', 'field_sources_retired', 'ipo_source_rows', 'ipo_field_winners',
  'ipo_field_overrides', 'field_source_overrides', 'ipo_reservation', 'ipo_shareholding', 'ipo_kpis',
  'ipo_selling_shareholders', 'data_conflicts', 'field_extraction_failures', 'ipo_slug_redirects', 'ipo_field_plan',
  'promoters', 'promoter_acquisition_ranges', 'ipo_intermediaries', 'brlm_track_record', 'ipo_risk_factors',
  'ipo_pipeline_steps', 'closed_ipo_resourcing', 'ipo_source_keys', 'ipo_identifier_aliases',
];

/**
 * The test site's OWN rows that point at an IPO: never read from live, kept across the load, their IPO link moved to
 * the copied IPO with the same id, else the same slug, else cleared. identity_observations holds the early-page trial
 * records requirement 1.20 counts.
 */
export const KEEP_TABLES = [
  'identity_observations', 'identity_link_verdicts', 'identity_holds', 'audit_logs', 'affiliate_clicks',
  'ipo_merge_log', 'extraction_logs', 'gmp_records',
];

/** Never read, never written: logins, admin settings, personal data, the test site's own run records and rules. */
export const UNTOUCHED_TABLES = [
  'admin_users', 'admin_sessions', 'admin_settings', 'identity_rules', 'broker_affiliates', 'scraper_logs',
  'scraper_steps', 'write_path_rank_rules', 'write_path_rule_changes', 'regulatory_limits',
];

/** Columns where the live admin's name or id can stand: that value is replaced by 'admin'. */
export const ADMIN_NAME_COLUMNS = {
  ipos: ['hidden_by', 'hidden_by_admin_id'],
  field_protection_metadata: ['manually_edited_by'],
  field_sources: ['updated_by'],
  field_sources_retired: ['updated_by'],
  field_source_overrides: ['set_by'],
  ipo_field_overrides: ['created_by'],
  data_conflicts: ['resolved_by'],
  ipo_source_keys: ['bound_by', 'superseded_by'],
  ipo_identifier_aliases: ['replaced_by_admin_id'],
  ipo_reviews: ['moderated_by'],
};
/** Free text an admin typed: not copied. */
export const ADMIN_NOTE_COLUMNS = {
  ipos: ['hidden_reason'],
  field_protection_metadata: ['edit_note'],
  data_conflicts: ['admin_note'],
  field_source_overrides: ['reason'],
  ipo_field_overrides: ['reason'],
};

const BATCH_BYTES = 4 * 1024 * 1024;
const q = (name) => `"${name.replaceAll('"', '""')}"`;
const ALL_WRITTEN = [...COPY_TABLES, ...KEEP_TABLES];

export class Refused extends Error {}

async function assertDatabase(client, expected, label) {
  const { rows } = await client.query('SELECT current_database() AS db');
  if (rows[0].db !== expected) throw new Refused(`${label} database is "${rows[0].db}", expected "${expected}"`);
}

async function columnsOf(client) {
  const { rows } = await client.query(
    `SELECT c.table_name AS t, c.column_name AS c, c.data_type AS type, c.is_nullable = 'YES' AS nullable,
            pg_get_serial_sequence(format('%I.%I', c.table_schema, c.table_name), c.column_name) AS seq
       FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.is_generated = 'NEVER' ORDER BY c.table_name, c.ordinal_position`,
  );
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.t)) map.set(r.t, new Map());
    map.get(r.t).set(r.c, r);
  }
  return map;
}

async function foreignKeys(client) {
  const { rows } = await client.query(
    `SELECT src.relname AS child, tgt.relname AS parent,
            (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attnum = c.conkey[1]) AS col
       FROM pg_constraint c JOIN pg_class src ON src.oid = c.conrelid JOIN pg_class tgt ON tgt.oid = c.confrelid
       JOIN pg_namespace n ON n.oid = src.relnamespace
      WHERE c.contype = 'f' AND n.nspname = 'public'`,
  );
  return rows;
}

/** Parents before children. Throws on a table outside both lists that hangs off a replaced one, and on a cycle. */
export function loadOrder(tables, fks) {
  const written = new Set(ALL_WRITTEN);
  const replaced = new Set(COPY_TABLES);
  const stray = [...new Set(fks.filter((f) => replaced.has(f.parent) && !written.has(f.child)).map((f) => f.child))];
  if (stray.length) throw new Refused(`table(s) ${stray.join(', ')} point at replaced IPO data but are in neither COPY_TABLES nor KEEP_TABLES (scripts/ops/copy-live-values.mjs)`);
  const inSet = new Set(tables);
  const out = [];
  const state = new Map();
  const visit = (t) => {
    if (state.get(t) === 'done') return;
    if (state.get(t) === 'open') throw new Refused(`foreign keys form a cycle at ${t}`);
    state.set(t, 'open');
    for (const f of fks) if (f.child === t && f.parent !== t && inSet.has(f.parent)) visit(f.parent);
    state.set(t, 'done');
    out.push(t);
  };
  tables.forEach(visit);
  return out;
}

/** One jsonb text per row into <dir>/<table>.ndjson. jsonb text holds no raw newline, and JS never parses it. */
async function exportTable(client, dir, table, cols, adminWords) {
  const select = cols.map((c) => {
    if (ADMIN_NOTE_COLUMNS[table]?.includes(c.c) && adminWords) return c.nullable ? `NULL AS ${q(c.c)}` : `'not copied' AS ${q(c.c)}`;
    if (ADMIN_NAME_COLUMNS[table]?.includes(c.c) && adminWords?.length) {
      const hit = `lower(${q(c.c)}::text) = ANY($1::text[])`;
      const to = c.type === 'uuid' ? (c.nullable ? 'NULL' : `'00000000-0000-0000-0000-000000000000'::uuid`) : `'admin'`;
      return `CASE WHEN ${hit} THEN ${to} ELSE ${q(c.c)} END AS ${q(c.c)}`;
    }
    return q(c.c);
  });
  const params = select.some((s) => s.includes('$1')) ? [adminWords] : [];
  await client.query(`DECLARE rows_cursor NO SCROLL CURSOR FOR SELECT to_jsonb(x)::text AS j FROM (SELECT ${select.join(', ')} FROM ${q(table)}) x`, params);
  const file = createWriteStream(join(dir, `${table}.ndjson`));
  let n = 0;
  for (;;) {
    const { rows } = await client.query('FETCH 500 FROM rows_cursor');
    if (rows.length === 0) break;
    n += rows.length;
    if (!file.write(rows.map((r) => `${r.j}\n`).join(''))) await once(file, 'drain');
  }
  await client.query('CLOSE rows_cursor');
  file.end();
  await once(file, 'finish');
  return n;
}

async function insertFile(client, path, table, target, cols) {
  const list = cols.map(q).join(', ');
  let batch = [];
  let bytes = 0;
  let n = 0;
  const flush = async () => {
    if (batch.length === 0) return;
    await client.query(`INSERT INTO ${target} (${list}) SELECT ${list} FROM jsonb_populate_recordset(NULL::${q(table)}, $1::jsonb)`, [`[${batch.join(',')}]`]);
    n += batch.length;
    batch = [];
    bytes = 0;
  };
  for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
    if (!line) continue;
    batch.push(line);
    bytes += line.length;
    if (bytes >= BATCH_BYTES) await flush();
  }
  await flush();
  return n;
}

const count = async (client, table) => Number((await client.query(`SELECT count(*)::bigint AS n FROM ${q(table)}`)).rows[0].n);

async function setSequences(client, table, cols) {
  for (const c of cols.values()) {
    if (!c.seq) continue;
    await client.query(`SELECT setval($1::regclass, greatest(coalesce((SELECT max(${q(c.c)}) FROM ${q(table)}), 0), 1))`, [c.seq]);
  }
}

/**
 * Replaces the test site's rows with the files in `dir`, inside one transaction. The KEEP tables' CURRENT rows stay,
 * in a copy and in a restore. `fromBackup` (restore): a kept row also gets back the IPO link it had before the copy,
 * and a row the copy had to drop returns.
 */
async function load(client, dir, { fromBackup = false }, log) {
  const keep = KEEP_TABLES;
  const columns = await columnsOf(client);
  const fks = await foreignKeys(client);
  const tables = ALL_WRITTEN.filter((t) => columns.has(t));
  const order = loadOrder(tables, fks);
  const report = [];
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL statement_timeout = '15min'");
    await client.query("SET LOCAL lock_timeout = '30s'");
    const before = new Map();
    for (const t of order) before.set(t, await count(client, t));
    await client.query('CREATE TEMP TABLE old_ipos ON COMMIT DROP AS SELECT id, slug FROM ipos');
    for (const t of keep.filter((k) => columns.has(k))) await client.query(`CREATE TEMP TABLE ${q(`keep_${t}`)} ON COMMIT DROP AS SELECT * FROM ${q(t)}`);
    for (const t of [...order].reverse()) await client.query(`DELETE FROM ${q(t)}`);

    for (const t of order) {
      if (keep.includes(t)) continue;
      const file = join(dir, `${t}.ndjson`);
      if (!existsSync(file)) {
        report.push({ table: t, before: before.get(t), after: 0, note: 'not on live' });
        continue;
      }
      const cols = await fileColumns(file, columns.get(t));
      // Through a temp table, so a table that points at itself loads in one statement.
      await client.query(`CREATE TEMP TABLE ${q(`load_${t}`)} (LIKE ${q(t)} INCLUDING DEFAULTS) ON COMMIT DROP`);
      const read = await insertFile(client, file, t, q(`load_${t}`), cols);
      const list = cols.map(q).join(', ');
      await client.query(`INSERT INTO ${q(t)} (${list}) OVERRIDING SYSTEM VALUE SELECT ${list} FROM ${q(`load_${t}`)}`);
      // The postponed_at trigger stamps "now" on insert; the live stamp is the value.
      if (t === 'ipos' && cols.includes('postponed_at')) {
        await client.query('UPDATE ipos i SET postponed_at = l.postponed_at FROM load_ipos l WHERE l.id = i.id AND i.postponed_at IS DISTINCT FROM l.postponed_at');
      }
      await setSequences(client, t, columns.get(t));
      const after = await count(client, t);
      if (after !== read) throw new Error(`${t}: ${read} rows read but ${after} stored`);
      report.push({ table: t, before: before.get(t), after });
    }

    for (const t of order.filter((k) => keep.includes(k))) {
      let dropped = 0;
      const links = fks.filter((x) => x.child === t && x.parent === 'ipos');
      if (fromBackup && links.length && existsSync(join(dir, `${t}.ndjson`))) await relink(client, dir, t, columns.get(t), links);
      const current = await count(client, `keep_${t}`);
      for (const f of links) {
        const tmp = q(`keep_${t}`);
        const missing = `${tmp}.${q(f.col)} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ipos n WHERE n.id = ${tmp}.${q(f.col)})`;
        await client.query(`UPDATE ${tmp} SET ${q(f.col)} = n.id FROM old_ipos o JOIN ipos n ON n.slug = o.slug WHERE ${missing} AND o.id = ${tmp}.${q(f.col)}`);
        if (columns.get(t).get(f.col).nullable) await client.query(`UPDATE ${tmp} SET ${q(f.col)} = NULL WHERE ${missing}`);
        else dropped += (await client.query(`DELETE FROM ${tmp} WHERE ${missing}`)).rowCount;
      }
      const list = [...columns.get(t).keys()].map(q).join(', ');
      await client.query(`INSERT INTO ${q(t)} (${list}) OVERRIDING SYSTEM VALUE SELECT ${list} FROM ${q(`keep_${t}`)}`);
      const after = await count(client, t);
      if (after !== current - dropped) throw new Error(`${t}: kept ${current} rows but ${after} stored`);
      report.push({ table: t, before: before.get(t), after, note: dropped ? `test-site rows kept; ${dropped} dropped (their IPO is not on live)` : 'test-site rows kept' });
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
  for (const r of report) log(`TABLE ${r.table} before=${r.before} after=${r.after}${r.note ? ` (${r.note})` : ''}`);
  return report;
}

/** Puts the backup's IPO links back on the kept rows (matched by primary key) and re-adds rows the copy dropped. */
async function relink(client, dir, t, cols, links) {
  const { rows } = await client.query(
    `SELECT a.attname AS c FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
      WHERE i.indrelid = $1::regclass AND i.indisprimary`,
    [t],
  );
  if (!rows.length) return;
  const file = join(dir, `${t}.ndjson`);
  const was = q(`was_${t}`);
  const tmp = q(`keep_${t}`);
  await client.query(`CREATE TEMP TABLE ${was} (LIKE ${q(t)} INCLUDING DEFAULTS) ON COMMIT DROP`);
  await insertFile(client, file, t, was, await fileColumns(file, cols));
  const same = rows.map((r) => `${tmp}.${q(r.c)} = w.${q(r.c)}`).join(' AND ');
  for (const f of links) {
    await client.query(`UPDATE ${tmp} SET ${q(f.col)} = w.${q(f.col)} FROM ${was} w WHERE ${same} AND w.${q(f.col)} IS NOT NULL`);
  }
  // Only a table whose link cannot be empty ever loses a row in a copy.
  if (links.some((f) => !cols.get(f.col).nullable)) {
    await client.query(`INSERT INTO ${tmp} SELECT * FROM ${was} w WHERE NOT EXISTS (SELECT 1 FROM ${tmp} WHERE ${same})`);
  }
}

/** The columns a file carries that the test site also has. */
async function fileColumns(file, targetColumns) {
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    if (!line) continue;
    return Object.keys(JSON.parse(line)).filter((c) => targetColumns.has(c));
  }
  return [...targetColumns.keys()];
}

async function adminWords(live, columns) {
  if (!columns.has('admin_users')) return [];
  // Read into memory only, to recognise these values; never written anywhere.
  const { rows } = await live.query('SELECT id::text AS id, name, email FROM admin_users');
  return [...new Set(rows.flatMap((r) => [r.id, r.name, r.email]).filter(Boolean).map((v) => String(v).toLowerCase()))];
}

async function exportAll(client, dir, tables, columns, wanted, words, log) {
  mkdirSync(dir, { recursive: true });
  for (const t of tables) {
    const cols = [...columns.get(t).values()].filter((c) => !wanted || wanted.has(t, c.c));
    const n = await exportTable(client, dir, t, cols, words);
    log(`EXPORTED ${t} rows=${n}`);
  }
}

export async function copy({ Client, liveUrl, testUrl, workDir, log = console.log }) {
  if (!liveUrl || !testUrl) throw new Refused('LIVE_DATABASE_URL and TEST_DATABASE_URL must both be set');
  const live = new Client({ connectionString: liveUrl, options: '-c timezone=UTC -c default_transaction_read_only=on' });
  const test = new Client({ connectionString: testUrl, options: '-c timezone=UTC' });
  try {
    await live.connect();
    await test.connect();
    await assertDatabase(live, LIVE_DB, 'live');
    await assertDatabase(test, TEST_DB, 'target');
    const testColumns = await columnsOf(test);
    const fks = await foreignKeys(test);
    loadOrder(ALL_WRITTEN.filter((t) => testColumns.has(t)), fks);

    const backup = join(workDir, 'backup');
    await test.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await exportAll(test, backup, ALL_WRITTEN.filter((t) => testColumns.has(t)), testColumns, null, null, () => {});
    await test.query('ROLLBACK');
    log(`BACKUP of the test site's rows: ${backup}`);

    const exported = join(workDir, 'live');
    await live.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const liveColumns = await columnsOf(live);
    const words = await adminWords(live, liveColumns);
    const shared = COPY_TABLES.filter((t) => liveColumns.has(t) && testColumns.has(t));
    for (const t of COPY_TABLES) {
      const only = [...(liveColumns.get(t)?.keys() ?? [])].filter((c) => testColumns.has(t) && !testColumns.get(t).has(c));
      if (only.length) log(`NOTE ${t}: live column(s) ${only.join(', ')} are not on the test site and are not copied`);
    }
    await exportAll(live, exported, shared, liveColumns, { has: (t, c) => testColumns.get(t).has(c) }, words, log);
    await live.query('ROLLBACK');

    await load(test, exported, {}, log);
    log('COPY_VERDICT=DONE');
    return 0;
  } finally {
    await live.end().catch(() => {});
    await test.end().catch(() => {});
  }
}

export async function restore({ Client, testUrl, backupDir, log = console.log }) {
  if (!testUrl) throw new Refused('TEST_DATABASE_URL must be set');
  if (!existsSync(join(backupDir, 'ipos.ndjson'))) throw new Refused(`${backupDir} holds no backup (no ipos.ndjson)`);
  const test = new Client({ connectionString: testUrl, options: '-c timezone=UTC' });
  try {
    await test.connect();
    await assertDatabase(test, TEST_DB, 'target');
    await load(test, backupDir, { fromBackup: true }, log);
    log('COPY_VERDICT=RESTORED');
    return 0;
  } finally {
    await test.end().catch(() => {});
  }
}

/**
 * The line a failure prints. The Actions log is PUBLIC and Postgres puts row values in `detail` and sometimes in the
 * message, so a database error is named by its code, table, column and constraint only; a connection error by its code.
 */
export function describeError(error) {
  if (error instanceof Refused) return error.message;
  if (typeof error?.code === 'string') {
    const at = ['table', 'column', 'constraint'].filter((k) => error[k]).map((k) => `${k} ${error[k]}`);
    return [`error code ${error.code}`, ...at].join(', ');
  }
  return error?.message ?? String(error);
}

async function main([mode, dir]) {
  if ((mode !== 'copy' && mode !== 'restore') || !dir) throw new Refused('usage: copy-live-values.mjs copy <work-dir> | restore <backup-dir>');
  const from = process.env.PG_FROM ?? fileURLToPath(new URL('../../package.json', import.meta.url));
  const { Client } = createRequire(from)('pg');
  const { LIVE_DATABASE_URL: liveUrl, TEST_DATABASE_URL: testUrl } = process.env;
  return mode === 'copy' ? copy({ Client, liveUrl, testUrl, workDir: dir }) : restore({ Client, testUrl, backupDir: dir });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error) => {
      console.log(`${error instanceof Refused ? 'REFUSED' : 'FAILED'}: ${describeError(error)}. The test site was not changed.`);
      console.log('COPY_VERDICT=NOT_DONE');
      process.exitCode = 1;
    },
  );
}
