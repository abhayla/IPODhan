#!/usr/bin/env node
// Staged upgrade for a database that predates the row-key promotion migration.
//
// Why: `drizzle-kit migrate` applies every pending migration in ONE transaction.
// A database at the Sept-2026 prod journal state gets `normalized_name` /
// `heading_hash` (DEFAULT '') from 20260909153933 and is then refused by the
// precheck of 20261206190738 (promote_gated_c3_e1_e2) on the first IPO with two
// '' rows. The backfill tools need the column, so they cannot run in between
// inside that single transaction. This helper lets scripts/deploy-linux.sh
// migrate to the step before the promotion, backfill, and then run the real
// migrate (docs/ops/prod-ops-recipes.md 8c/8d; OD-146 one deploy).
//
//   status <DATABASE_URL> <journal.json> <promotionTag>   prints pending|applied
//   stage  <migrationsDir> <promotionTag> <outDir>        copies the migrations
//          with the journal cut BEFORE <promotionTag>; prints the number of
//          entries kept.
// Exit codes: 0 ok, 1 failure with its reason on stderr, 2 usage.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function readJournal(journalPath) {
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
  if (!Array.isArray(journal.entries)) throw new Error(`journal has no entries array: ${journalPath}`);
  return journal;
}

export function promotionEntry(journal, tag) {
  const idx = journal.entries.findIndex((e) => e.tag === tag);
  if (idx < 0) throw new Error(`promotion migration '${tag}' is not in the journal`);
  return { idx, when: Number(journal.entries[idx].when) };
}

// drizzle's migrate() treats a migration as new when its `when` is greater than
// MAX(created_at) in drizzle.__drizzle_migrations (assert-migrations-applied.sh).
export function isPromotionPending(maxCreatedAtMs, journal, tag) {
  const { when } = promotionEntry(journal, tag);
  return maxCreatedAtMs === null || maxCreatedAtMs < when;
}

export function stageMigrations(migrationsDir, tag, outDir) {
  const journal = readJournal(path.join(migrationsDir, 'meta', '_journal.json'));
  const { idx } = promotionEntry(journal, tag);
  if (idx === 0) throw new Error('promotion migration is the first journal entry; nothing to stage before it');
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) {
    throw new Error(`outDir is not empty: ${outDir}`);
  }
  fs.cpSync(migrationsDir, outDir, { recursive: true });
  const kept = { ...journal, entries: journal.entries.slice(0, idx) };
  fs.writeFileSync(path.join(outDir, 'meta', '_journal.json'), `${JSON.stringify(kept, null, 2)}\n`);
  return kept.entries.length;
}

async function maxCreatedAt(databaseUrl) {
  // Resolve `pg` from web/, where it is a dependency; this file lives in scripts/deploy.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const requireFromWeb = createRequire(path.join(here, '..', '..', 'web', 'package.json'));
  const { Client } = requireFromWeb('pg');
  const client = new Client({ connectionString: databaseUrl, options: '-c timezone=UTC' });
  await client.connect();
  try {
    const t = await client.query(`SELECT to_regclass('drizzle.__drizzle_migrations') AS t`);
    if (!t.rows[0].t) return null;
    const r = await client.query('SELECT MAX(created_at)::text AS m FROM drizzle.__drizzle_migrations');
    return r.rows[0].m === null ? null : Number(r.rows[0].m);
  } finally {
    await client.end();
  }
}

async function main(argv) {
  const [cmd, ...args] = argv;
  if (cmd === 'status' && args.length === 3) {
    const [url, journalPath, tag] = args;
    const journal = readJournal(journalPath);
    const max = await maxCreatedAt(url);
    console.log(isPromotionPending(max, journal, tag) ? 'pending' : 'applied');
    return 0;
  }
  if (cmd === 'stage' && args.length === 3) {
    console.log(String(stageMigrations(args[0], args[1], args[2])));
    return 0;
  }
  console.error('usage: staged-promotion-prereqs.mjs status <DATABASE_URL> <journal.json> <tag> | stage <migrationsDir> <tag> <outDir>');
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`staged-promotion-prereqs: ${e?.cause?.message ?? e?.message ?? e}`);
      process.exit(1);
    },
  );
}
