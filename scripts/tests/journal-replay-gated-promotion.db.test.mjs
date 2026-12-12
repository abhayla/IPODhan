// Journal-replay drift guard + the gated-DDL promotion's slot-state proof.
//
// WHAT HAPPENED (2026-12-06): a fresh Postgres built by `drizzle-kit migrate`
// (the journal) carried 11 drift findings against packages/shared/src/db/schema.ts:
// seven listing_performance type widenings (_gated/C3) and four row-key UNIQUE
// constraints (_gated/E1, _gated/E2). schema.ts declared the end state those
// gated files produce, but the files were never in meta/_journal.json, so no
// journal-built database could ever match schema.ts. CI replayed the journal
// too - and then suppressed exactly those 11 with SCHEMA_DRIFT_IGNORE_GATED=1.
//
// CLASS: any object schema.ts declares whose DDL lives only outside the journal
// (_gated/, _repair/, a hand-run script). This test replays the WHOLE journal
// into a scratch database and runs the real drift assert BARE (no gated
// suppression). A new member of the class turns it red.
//
// It also proves the promotion migration (20261206*_promote_gated_c3_e1_e2.sql)
// in all three states a real slot can be in: already hand-applied (no-op), not
// applied with clean data (applies), and not applied with '' / duplicate row
// keys (refuses with counts, rolls back, changes nothing).
//
// SAFETY: refuses unless the admin connection's current_database() ends in
// '_test' AND the server is local (localhost / 127.0.0.1 / ::1) - ipodhan_test
// on the shared DB host sits beside prod, so a tunnelled DATABASE_URL is never
// enough. A non-local server needs JOURNAL_REPLAY_TEST_DATABASE_URL set on
// purpose. Creates its own scratch database ipodhan_jr_<run>_test and drops it
// in after(). NEVER point this at ipodhan or ipodhan_staging.
//
// Usage: DATABASE_URL=postgresql://postgres:<pw>@localhost:5432/ipodhan_test \
//          node --test scripts/tests/journal-replay-gated-promotion.db.test.mjs
// With no URL configured the tests SKIP loudly (they never silently pass).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUtcPool } from '../lib/pg-utc.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'web', 'drizzle', 'migrations');
const ADMIN_URL = process.env.JOURNAL_REPLAY_TEST_DATABASE_URL || process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || null;
const RUN = Math.random().toString(36).slice(2, 10);
const SCRATCH_DB = `ipodhan_jr_${RUN}_test`;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
let skipReason = ADMIN_URL ? null : 'no JOURNAL_REPLAY_TEST_DATABASE_URL / TEST_DATABASE_URL / DATABASE_URL configured';
if (ADMIN_URL && !process.env.JOURNAL_REPLAY_TEST_DATABASE_URL && !LOCAL_HOSTS.has(new URL(ADMIN_URL).hostname)) {
  skipReason = `refusing to CREATE DATABASE on non-local host ${new URL(ADMIN_URL).hostname}; set JOURNAL_REPLAY_TEST_DATABASE_URL explicitly`;
}
let scratchUrl = null;
let created = false;

function withDatabase(url, dbName) {
  const u = new URL(url);
  u.pathname = `/${dbName}`;
  return u.toString();
}

// Sanctioned pool factory (scripts/ci/pg-construction-sites.mjs): -c timezone=UTC.
async function withPoolClient(url, fn) {
  const pool = createUtcPool({ connectionString: url, connectionTimeoutMillis: 5000, max: 1 });
  const c = await pool.connect();
  try {
    return await fn(c);
  } finally {
    c.release();
    await pool.end();
  }
}

const withAdmin = (fn) => withPoolClient(ADMIN_URL, fn);

const withScratch = (fn) => withPoolClient(scratchUrl, fn);

function promotionSql() {
  const journal = JSON.parse(readFileSync(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8'));
  const entry = journal.entries.find((e) => /promote_gated_c3_e1_e2$/.test(e.tag));
  assert.ok(entry, 'the C3/E1/E2 promotion migration must be in meta/_journal.json');
  return readFileSync(path.join(MIGRATIONS_DIR, `${entry.tag}.sql`), 'utf8').replaceAll('--> statement-breakpoint', '');
}

/** Runs the promotion migration the way drizzle-kit migrate does: one transaction. */
async function applyPromotion(c) {
  await c.query('BEGIN');
  try {
    await c.query(promotionSql());
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  }
}

const colType = (c, table, col) =>
  c
    .query(
      `SELECT format_type(a.atttypid, a.atttypmod) AS t FROM pg_attribute a
        WHERE a.attrelid = to_regclass($1) AND a.attname = $2 AND NOT a.attisdropped`,
      [`public.${table}`, col]
    )
    .then((r) => r.rows[0]?.t);

const uniqueNames = (c, table) =>
  c
    .query(`SELECT conname FROM pg_constraint WHERE conrelid = to_regclass($1) AND contype = 'u' ORDER BY conname`, [`public.${table}`])
    .then((r) => r.rows.map((x) => x.conname));

before(async () => {
  if (skipReason) return;
  try {
    await withAdmin(async (c) => {
      const { rows } = await c.query('SELECT current_database() AS db');
      if (!/_test$/.test(rows[0].db)) throw new Error(`refusing: current_database() is ${rows[0].db}, not a *_test database`);
      await c.query(`CREATE DATABASE "${SCRATCH_DB}"`);
      created = true;
    });
  } catch (e) {
    if (/refusing/.test(e.message)) throw e;
    skipReason = `cannot create scratch database: ${e.message}`;
    return;
  }
  scratchUrl = withDatabase(ADMIN_URL, SCRATCH_DB);
  const env = { ...process.env, DATABASE_URL: scratchUrl };
  const r = spawnSync('npx', ['drizzle-kit', 'migrate'], { cwd: path.join(REPO_ROOT, 'web'), env, encoding: 'utf8', timeout: 180_000 });
  assert.equal(r.status, 0, `drizzle-kit migrate (journal replay) failed:\n${r.stdout}\n${r.stderr}`);
});

after(async () => {
  if (!created) return;
  await withAdmin((c) => c.query(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`));
});

test('a database built ONLY from the journal matches schema.ts with no gated suppression', (t) => {
  if (skipReason) return t.skip(skipReason);
  const env = { ...process.env };
  delete env.SCHEMA_DRIFT_IGNORE_GATED;
  const r = spawnSync('npx', ['tsx', path.join(REPO_ROOT, 'scripts', 'assert-schema-drift.ts'), scratchUrl], {
    cwd: REPO_ROOT,
    env,
    encoding: 'utf8',
    timeout: 180_000,
  });
  assert.equal(r.status, 0, `journal-built database drifts from schema.ts:\n${r.stdout}\n${r.stderr}`);
});

test('promotion is a no-op on a slot that already has C3/E1/E2 (hand-applied or journaled)', async (t) => {
  if (skipReason) return t.skip(skipReason);
  await withScratch(async (c) => {
    const before = await uniqueNames(c, 'ipo_risk_factors');
    await applyPromotion(c);
    assert.deepEqual(await uniqueNames(c, 'ipo_risk_factors'), before);
    assert.deepEqual(await uniqueNames(c, 'promoters'), ['unique_promoters_ipo_id_normalized_name']);
    assert.equal(await colType(c, 'listing_performance', 'listing_price'), 'numeric(10,2)');
    assert.equal(await colType(c, 'listing_performance', 'current_gain_percent'), 'numeric(7,2)');
  });
});

test('on an unapplied slot it refuses on COLLIDING row keys (with counts), changes nothing, then applies once they no longer collide', async (t) => {
  if (skipReason) return t.skip(skipReason);
  await withScratch(async (c) => {
    // Put the slot back in the pre-C3/E1/E2 state every unapplied slot is in.
    await c.query(`
      ALTER TABLE promoters DROP CONSTRAINT unique_promoters_ipo_id_normalized_name;
      ALTER TABLE peer_companies DROP CONSTRAINT unique_peer_companies_ipo_id_normalized_name;
      ALTER TABLE ipo_intermediaries DROP CONSTRAINT unique_ipo_intermediaries_ipo_id_role_normalized_name;
      ALTER TABLE ipo_risk_factors DROP CONSTRAINT unique_ipo_risk_factors_ipo_heading_hash;
      ALTER TABLE ipo_risk_factors ADD CONSTRAINT unique_ipo_risk_factors_ipo_seq UNIQUE (ipo_id, seq);
      ALTER TABLE listing_performance
        ALTER COLUMN listing_price TYPE integer USING listing_price::integer,
        ALTER COLUMN issue_price TYPE integer USING issue_price::integer,
        ALTER COLUMN current_price TYPE integer USING current_price::integer,
        ALTER COLUMN current_price_bse TYPE integer USING current_price_bse::integer,
        ALTER COLUMN current_price_nse TYPE integer USING current_price_nse::integer,
        ALTER COLUMN listing_gain_percent TYPE numeric(5,2),
        ALTER COLUMN current_gain_percent TYPE numeric(5,2);
    `);
    const { rows } = await c.query(
      `INSERT INTO ipos (company_name, slug, status, offering_type) VALUES ('JR Seed Ltd', $1, 'UPCOMING', 'IPO') RETURNING id`,
      [`jr-${RUN}`]
    );
    const ipoId = rows[0].id;
    await c.query(`INSERT INTO promoters (ipo_id, name) VALUES ($1, 'A Person'), ($1, 'B Person')`, [ipoId]);
    await c.query(`INSERT INTO ipo_risk_factors (ipo_id, seq, heading, heading_hash) VALUES ($1, 1, 'Risk', 'h1'), ($1, 2, 'Risk', 'h1')`, [ipoId]);
    await c.query(`INSERT INTO listing_performance (ipo_id, listing_price, issue_price, listing_gain_percent) VALUES ($1, 145, 120, 20.83)`, [ipoId]);

    await assert.rejects(applyPromotion(c), (e) => {
      assert.match(e.message, /promoters: 1 surplus row\(s\) sharing \(ipo_id, normalized_name\), 1 of them with normalized_name = ''/);
      assert.match(e.message, /ipo_risk_factors: 1 surplus row\(s\) sharing \(ipo_id, heading_hash\), 0 of them/);
      assert.match(e.message, /prod-ops-recipes\.md/);
      return true;
    });
    // Whole migration rolled back: the widening did not happen either.
    assert.equal(await colType(c, 'listing_performance', 'listing_price'), 'integer');
    assert.deepEqual(await uniqueNames(c, 'ipo_risk_factors'), ['unique_ipo_risk_factors_ipo_seq']);

    // Key ONE promoter only: the other keeps '' as a singleton, which a UNIQUE
    // constraint accepts, so the migration must apply rather than over-refuse
    // (the backfill cannot key every row - its nullKey / skippedHeld rows).
    await c.query(`UPDATE promoters SET normalized_name = 'a person' WHERE ipo_id = $1 AND name = 'A Person'`, [ipoId]);
    await c.query(`DELETE FROM ipo_risk_factors WHERE ipo_id = $1 AND seq = 2`, [ipoId]);
    await applyPromotion(c);

    assert.deepEqual(await uniqueNames(c, 'ipo_risk_factors'), ['unique_ipo_risk_factors_ipo_heading_hash']);
    assert.deepEqual(await uniqueNames(c, 'promoters'), ['unique_promoters_ipo_id_normalized_name']);
    assert.deepEqual(await uniqueNames(c, 'peer_companies'), ['unique_peer_companies_ipo_id_normalized_name']);
    assert.deepEqual(await uniqueNames(c, 'ipo_intermediaries'), ['unique_ipo_intermediaries_ipo_id_role_normalized_name']);
    for (const col of ['listing_price', 'issue_price', 'current_price', 'current_price_bse', 'current_price_nse']) {
      assert.equal(await colType(c, 'listing_performance', col), 'numeric(10,2)', col);
    }
    assert.equal(await colType(c, 'listing_performance', 'listing_gain_percent'), 'numeric(7,2)');
    const lp = await c.query(`SELECT listing_price::text, listing_gain_percent::text FROM listing_performance WHERE ipo_id = $1`, [ipoId]);
    assert.deepEqual(lp.rows[0], { listing_price: '145.00', listing_gain_percent: '20.83' });
    // schema.ts still declares the '' default; the promotion must not drop it.
    const def = await c.query(
      `SELECT column_default FROM information_schema.columns WHERE table_name = 'promoters' AND column_name = 'normalized_name'`
    );
    assert.match(def.rows[0].column_default, /''/);

    // Re-run after apply: still a no-op.
    await applyPromotion(c);
    await c.query(`DELETE FROM ipos WHERE id = $1`, [ipoId]);
  });
});

test('a same-named constraint of the wrong shape is refused, not taken as already applied', async (t) => {
  if (skipReason) return t.skip(skipReason);
  await withScratch(async (c) => {
    await c.query(`ALTER TABLE promoters DROP CONSTRAINT unique_promoters_ipo_id_normalized_name`);
    await c.query(`ALTER TABLE promoters ADD CONSTRAINT unique_promoters_ipo_id_normalized_name UNIQUE (ipo_id)`);
    await assert.rejects(applyPromotion(c), /promoters: constraint unique_promoters_ipo_id_normalized_name exists as type u on \(ipo_id\), expected UNIQUE \(ipo_id, normalized_name\)/);
    await c.query(`ALTER TABLE promoters DROP CONSTRAINT unique_promoters_ipo_id_normalized_name`);
    await applyPromotion(c);
    assert.deepEqual(await uniqueNames(c, 'promoters'), ['unique_promoters_ipo_id_normalized_name']);
  });
});

test('a view over a column that must be widened gets a named refusal, not a raw ALTER error', async (t) => {
  if (skipReason) return t.skip(skipReason);
  await withScratch(async (c) => {
    await c.query(`ALTER TABLE listing_performance ALTER COLUMN listing_price TYPE integer USING listing_price::integer`);
    await c.query(`CREATE VIEW jr_lp_view AS SELECT listing_price FROM listing_performance`);
    await assert.rejects(applyPromotion(c), /listing_performance: view\(s\) jr_lp_view depend on a column that must be widened/);
    await c.query(`DROP VIEW jr_lp_view`);
    await applyPromotion(c);
    assert.equal(await colType(c, 'listing_performance', 'listing_price'), 'numeric(10,2)');
  });
});
