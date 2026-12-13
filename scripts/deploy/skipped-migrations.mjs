#!/usr/bin/env node
// Journal entries drizzle's migrate() will never apply on a given database.
//
// Why: migrate() applies an entry only when its journal `when` is above
// MAX(created_at) in drizzle.__drizzle_migrations; the stored hash is never
// compared. A database that recorded an entry under a later date than the
// journal now carries (prod: 0049 and icy_firelord recorded at 1789031999000 /
// 1789032000000, journal corrected to 2026-09-06 by #442) skips every entry
// dated below that record for good. Prod deploy 2026-12-13 (run 49115672039):
// left_loners, sloppy_morph (normalized_name) and salty_shen (row_key) were
// skipped, and 20260910191610 then failed on the missing row_key column.
//
// An entry counts as recorded when the ledger holds its sha256 (what migrate()
// stores) or `baseline:<tag>` (web/drizzle/migrations/_repair baseline rows).
//
//   status   <DATABASE_URL> <migrationsDir>   print the skipped entries (read only)
//   apply    <DATABASE_URL> <migrationsDir>   run them in ONE transaction, record each
//                                            under its own journal `when`
//   verify   <DATABASE_URL> <migrationsDir>   exit 1 unless every journal entry is recorded
//   from-log <readingLog>   <migrationsDir>   `status` from a schema-readings.yml
//                                            Reading 4 log (pre-flight, no database); exit 1 on WOULD_REFUSE
// Exit codes: 0 ok, 1 failure or refusal with its reason on stderr, 2 usage.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BREAKPOINT = '--> statement-breakpoint';

export function journalWithHashes(migrationsDir) {
  const journal = JSON.parse(fs.readFileSync(path.join(migrationsDir, 'meta', '_journal.json'), 'utf8'));
  if (!Array.isArray(journal.entries)) throw new Error(`journal has no entries array under ${migrationsDir}`);
  return journal.entries.map((e, idx) => {
    const sql = fs.readFileSync(path.join(migrationsDir, `${e.tag}.sql`), 'utf8');
    return { idx, tag: e.tag, when: Number(e.when), sql, hash: crypto.createHash('sha256').update(sql).digest('hex') };
  });
}

/**
 * @param entries journalWithHashes() output
 * @param ledger  [{ hash, createdAt }] rows of drizzle.__drizzle_migrations
 * @returns skipped: entries migrate() will never apply (dated at or below the newest record, not
 *          recorded); pending: entries migrate() will apply; unknownRecords: ledger rows that name
 *          no journal entry (an edited migration file looks exactly like this plus one skipped entry).
 */
export function classifyJournal(entries, ledger) {
  const recorded = new Set(ledger.map((r) => r.hash));
  const max = ledger.reduce((m, r) => Math.max(m, Number(r.createdAt)), -Infinity);
  const isRecorded = (e) => recorded.has(e.hash) || recorded.has(`baseline:${e.tag}`);
  const known = new Set(entries.flatMap((e) => [e.hash, `baseline:${e.tag}`]));
  return {
    maxCreatedAt: Number.isFinite(max) ? max : null,
    skipped: entries.filter((e) => e.when <= max && !isRecorded(e)),
    pending: entries.filter((e) => e.when > max),
    unknownRecords: ledger.filter((r) => !known.has(r.hash)),
  };
}

// Accepts a raw Actions job log: every line may carry a timestamp prefix, and the log echoes the
// step's own script (which contains these same words inside console.log calls), so only lines
// that END in the printed shape count.
export function parseReadingLog(text) {
  const rows = [];
  let count = null;
  for (const line of text.split('\n')) {
    const row = line.match(/(?:^|\s)LEDGER_ROW (\d+) ([0-9a-f]{64}|baseline:\S+)\s*$/);
    if (row) rows.push({ createdAt: Number(row[1]), hash: row[2] });
    const total = line.match(/(?:^|\s)LEDGER_ROWS=(\d+)(?: \(no drizzle\.__drizzle_migrations table\))?\s*$/);
    if (total) count = Number(total[1]);
  }
  if (count === null) throw new Error('no LEDGER_ROWS line: not a Reading 4 log');
  if (count !== rows.length) throw new Error(`LEDGER_ROWS=${count} but ${rows.length} LEDGER_ROW lines parsed`);
  return rows;
}

export function report(result) {
  const lines = [`LEDGER_MAX_CREATED_AT=${result.maxCreatedAt ?? 'none'}`, `SKIPPED=${result.skipped.length}`];
  for (const e of result.skipped) lines.push(`SKIPPED_ENTRY idx=${e.idx} when=${e.when} ${e.tag}`);
  lines.push(`UNKNOWN_RECORDS=${result.unknownRecords.length}`);
  for (const r of result.unknownRecords) lines.push(`UNKNOWN_RECORD created_at=${r.createdAt} ${r.hash}`);
  lines.push(`PENDING=${result.pending.length}`);
  return lines.join('\n');
}

// A skipped entry beside a record that names no journal entry is what an edited, already-applied
// migration file looks like. Running it again could change data twice, so that case is refused.
export function refusalReason(result) {
  if (result.skipped.length > 0 && result.unknownRecords.length > 0) {
    return `${result.skipped.length} skipped entr(ies) AND ${result.unknownRecords.length} ledger record(s) that match no journal entry: ` +
      'cannot tell a never-applied migration from an edited one. Compare the named files with git history and the live schema by hand before any redeploy.';
  }
  return null;
}

async function readLedger(client) {
  const t = await client.query(`SELECT to_regclass('drizzle.__drizzle_migrations') AS t`);
  if (!t.rows[0].t) return [];
  const r = await client.query('SELECT hash, created_at::text AS created_at FROM drizzle.__drizzle_migrations');
  return r.rows.map((x) => ({ hash: x.hash, createdAt: Number(x.created_at) }));
}

async function withClient(databaseUrl, fn) {
  const { createUtcPool } = await import('../lib/pg-utc.mjs');
  const pool = createUtcPool({ connectionString: databaseUrl, max: 1 });
  const client = await pool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
    await pool.end();
  }
}

async function main(argv) {
  const [cmd, a, migrationsDir] = argv;
  if (!['status', 'apply', 'verify', 'from-log'].includes(cmd) || !a || !migrationsDir || argv.length !== 3) {
    console.error('usage: skipped-migrations.mjs status|apply|verify <DATABASE_URL> <migrationsDir> | from-log <readingLog> <migrationsDir>');
    return 2;
  }
  const entries = journalWithHashes(migrationsDir);
  if (cmd === 'from-log') {
    const result = classifyJournal(entries, parseReadingLog(fs.readFileSync(a, 'utf8')));
    console.log(report(result));
    const refusal = refusalReason(result);
    if (refusal) console.log(`WOULD_REFUSE ${refusal}`);
    return refusal ? 1 : 0;
  }
  return withClient(a, async (client) => {
    if (cmd === 'status') {
      console.log(report(classifyJournal(entries, await readLedger(client))));
      return 0;
    }
    if (cmd === 'verify') {
      const result = classifyJournal(entries, await readLedger(client));
      console.log(report(result));
      if (result.skipped.length > 0 || result.pending.length > 0) {
        console.error(`FATAL: ${result.skipped.length} skipped and ${result.pending.length} pending journal entr(ies) are not recorded in this database.`);
        return 1;
      }
      return 0;
    }
    // The session runs with timezone=UTC (pg-utc); drizzle-kit uses the database default. No
    // difference for DDL like today's three entries; a skipped entry with a timestamp cast needs a look.
    await client.query('BEGIN');
    try {
      // Same lock for every deploy of this database, so two cannot both read "skipped" and run it twice.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('ipodhan:skipped-migrations'))`);
      const result = classifyJournal(entries, await readLedger(client));
      console.log(report(result));
      const refusal = refusalReason(result);
      if (refusal) throw new Error(`REFUSED: ${refusal}`);
      for (const e of result.skipped) {
        console.log(`APPLYING idx=${e.idx} ${e.tag}`);
        for (const statement of e.sql.split(BREAKPOINT).map((s) => s.trim()).filter(Boolean)) {
          try {
            await client.query(statement);
          } catch (err) {
            throw new Error(`${e.tag}: ${err.message} [statement: ${statement.slice(0, 160)}]`, { cause: err });
          }
        }
        await client.query('INSERT INTO drizzle.__drizzle_migrations ("hash", "created_at") VALUES ($1, $2)', [e.hash, e.when]);
      }
      await client.query('COMMIT');
      console.log(`APPLIED=${result.skipped.length}`);
      return 0;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      console.error(`FATAL: skipped-migrations apply rolled back, the database is unchanged: ${err.message}`);
      return 1;
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`skipped-migrations: ${e?.cause?.message ?? e?.message ?? e}`);
      process.exit(1);
    },
  );
}
