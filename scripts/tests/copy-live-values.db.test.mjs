// End to end on two real local databases built from the migration journal: `ipodhan` (stands for live) and
// `ipodhan_staging` (the test site). COPY_TEST_TEMPLATE_URL = a migrated database to clone them from. CI sets it in
// the scraper-document-integration job; without it the suite is skipped (and CI checks that it was not).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copy, restore, COPY_TABLES, KEEP_TABLES, UNTOUCHED_TABLES, Refused, describeError } from '../ops/copy-live-values.mjs';

const templateUrl = process.env.COPY_TEST_TEMPLATE_URL;
const skip = templateUrl ? false : 'COPY_TEST_TEMPLATE_URL not set';
const require = createRequire(new URL('../../packages/shared/package.json', import.meta.url));

test('every table in the schema is classified, so a new table cannot be emptied or leaked by surprise', () => {
  const schema = readFileSync(new URL('../../packages/shared/src/db/schema.ts', import.meta.url), 'utf8');
  const tables = [...schema.matchAll(/pgTable\(\s*'([a-z0-9_]+)'/g)].map((m) => m[1]).sort();
  const classified = [...COPY_TABLES, ...KEEP_TABLES, ...UNTOUCHED_TABLES].sort();
  assert.equal(new Set(classified).size, classified.length, 'a table is in two lists');
  assert.deepEqual(tables, classified);
});

test('a database error is logged without the row values Postgres puts in it (the Actions log is public)', () => {
  const error = Object.assign(new Error('invalid input syntax for type uuid: "secret@example.test"'), {
    code: '23502', table: 'audit_logs', column: 'ip_address', detail: 'Failing row contains (secret@example.test, 10.0.0.1).',
  });
  assert.equal(describeError(error), 'error code 23502, table audit_logs, column ip_address');
});

test('login, admin, user and session tables are never copied', () => {
  for (const t of COPY_TABLES) assert.doesNotMatch(t, /admin|user|session|contact|audit|identity_(rules|holds|link|obs)|click/);
});

let Client;
let urls;
let work;
const urlFor = (db) => Object.assign(new URL(templateUrl), { pathname: `/${db}` }).toString();
async function withClient(url, fn) {
  const c = new Client({ connectionString: url, options: '-c timezone=UTC' });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
const sql = (db, text, params) => withClient(urls[db], async (c) => (await c.query(text, params)).rows);
const quiet = () => {};

const IPO = '11111111-1111-1111-1111-111111111111';
const IPO_TEST_ONLY_ID = '22222222-2222-2222-2222-222222222222';
const EARLY_ONLY = '33333333-3333-3333-3333-333333333333';
const addIpo = (db, id, slug, extra = {}) => {
  const row = { id, slug, company_name: slug, category: 'MAINBOARD', status: 'OPEN', offering_type: 'IPO', ...extra };
  const cols = Object.keys(row);
  return sql(db, `INSERT INTO ipos (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')})`, Object.values(row));
};

before(async () => {
  if (skip) return;
  ({ Client } = require('pg'));
  const template = new URL(templateUrl).pathname.slice(1);
  await withClient(urlFor('postgres'), async (c) => {
    for (const db of ['ipodhan', 'ipodhan_staging']) {
      await c.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
      await c.query(`CREATE DATABASE ${db} TEMPLATE ${template}`);
    }
  });
  urls = { live: urlFor('ipodhan'), test: urlFor('ipodhan_staging') };
  work = mkdtempSync(join(tmpdir(), 'copy-live-'));

  await sql('live', `INSERT INTO admin_users (name, email, phone, password_hash) VALUES ('Live Admin', 'live@example.test', '9000000000', 'secret-hash')`);
  await addIpo('live', IPO, 'utazzo-services', { status: 'POSTPONED', hidden_by: 'Live Admin', postponed_at: '2026-12-01 04:00:00' });
  await sql('live', `UPDATE ipos SET postponed_at = '2026-12-01 04:00:00' WHERE id = $1`, [IPO]);
  await sql('live', `INSERT INTO field_sources (ipo_id, table_name, field_name, source, updated_by) VALUES ($1, 'ipos', 'lot_size', 'ADMIN', 'Live Admin'), ($1, 'ipos', 'open_date', 'BSE', 'SYSTEM')`, [IPO]);

  // The test site: the same company under another id and page address, one IPO of its own with an early-page record.
  await addIpo('test', IPO_TEST_ONLY_ID, 'utazzo-services', { status: 'OPEN' });
  await addIpo('test', EARLY_ONLY, 'early-page-only-ltd');
  await sql('test', `INSERT INTO identity_observations (kind, claim_key, ipo_id, observed_on, payload) VALUES
    ('EARLY_ROW', '1', NULL, '2026-12-20', '{}'), ('EARLY_BIND', '1', $1, '2026-12-21', '{}'), ('EARLY_BIND', '2', $2, '2026-12-22', '{}')`, [IPO_TEST_ONLY_ID, EARLY_ONLY]);
  await sql('test', `INSERT INTO admin_users (name, email, phone, password_hash) VALUES ('Test Admin', 'test@example.test', '9111111111', 'test-hash')`);
  await sql('test', `INSERT INTO scraper_steps (cycle_id, step, status, duration_ms, trigger) VALUES (gen_random_uuid(), 'job:data', 'ok', 1, 'schedule')`);
});

after(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

const snapshot = async () => ({
  ipos: await sql('test', 'SELECT id, slug, status::text, hidden_by, postponed_at::text FROM ipos ORDER BY slug'),
  early: await sql('test', 'SELECT kind, claim_key, ipo_id FROM identity_observations ORDER BY kind, claim_key'),
  admins: await sql('test', 'SELECT name FROM admin_users'),
  steps: await sql('test', 'SELECT step FROM scraper_steps'),
  sources: await sql('test', 'SELECT field_name, updated_by FROM field_sources ORDER BY field_name'),
});

test('planted wrong targets are refused and nothing is written', { skip }, async () => {
  const start = await snapshot();
  const liveStart = await sql('live', 'SELECT id, slug, status::text FROM ipos');
  const attempts = [
    { liveUrl: urls.live, testUrl: urls.live },          // target is the live database
    { liveUrl: urls.test, testUrl: urls.test },          // "live" is the test database
    { liveUrl: urls.test, testUrl: urls.live },          // swapped
    { liveUrl: urls.live, testUrl: templateUrl },        // some other database
  ];
  for (const a of attempts) await assert.rejects(copy({ Client, ...a, workDir: join(work, 'refused'), log: quiet }), Refused);
  await assert.rejects(restore({ Client, testUrl: urls.live, backupDir: work, log: quiet }), Refused);
  assert.deepEqual(await snapshot(), start);
  assert.deepEqual(await sql('live', 'SELECT id, slug, status::text FROM ipos'), liveStart);
});

test('a load that fails leaves the test site exactly as it was', { skip }, async () => {
  const start = await snapshot();
  await sql('test', 'ALTER TABLE field_sources ADD CONSTRAINT planted_failure CHECK (field_name <> \'lot_size\')');
  try {
    await assert.rejects(copy({ Client, liveUrl: urls.live, testUrl: urls.test, workDir: join(work, 'fails'), log: quiet }), /planted_failure/);
  } finally {
    await sql('test', 'ALTER TABLE field_sources DROP CONSTRAINT planted_failure');
  }
  assert.deepEqual(await snapshot(), start);
});

test('a table that hangs off IPO data and is in no list stops the copy', { skip }, async () => {
  await sql('test', 'CREATE TABLE planted_child (ipo_id uuid REFERENCES ipos(id) ON DELETE CASCADE)');
  try {
    await assert.rejects(copy({ Client, liveUrl: urls.live, testUrl: urls.test, workDir: join(work, 'stray'), log: quiet }), /planted_child/);
  } finally {
    await sql('test', 'DROP TABLE planted_child');
  }
});

test('copy brings live values, keeps the trial records and the test site own rows, carries no admin identity; restore undoes it', { skip }, async () => {
  const start = await snapshot();
  const liveStart = await sql('live', 'SELECT id, slug, hidden_by FROM ipos');
  const lines = [];
  const dir = join(work, 'ok');
  assert.equal(await copy({ Client, liveUrl: urls.live, testUrl: urls.test, workDir: dir, log: (l) => lines.push(l) }), 0);

  const got = await snapshot();
  assert.deepEqual(got.ipos, [{ id: IPO, slug: 'utazzo-services', status: 'POSTPONED', hidden_by: 'admin', postponed_at: '2026-12-01 04:00:00' }]);
  assert.deepEqual(got.early, [
    { kind: 'EARLY_BIND', claim_key: '1', ipo_id: IPO },   // same page address: moved to the live id
    { kind: 'EARLY_BIND', claim_key: '2', ipo_id: null },  // its IPO is not on live: the record stays
    { kind: 'EARLY_ROW', claim_key: '1', ipo_id: null },
  ]);
  assert.deepEqual(got.admins, [{ name: 'Test Admin' }]);
  assert.deepEqual(got.steps, start.steps);
  assert.deepEqual(got.sources, [{ field_name: 'lot_size', updated_by: 'admin' }, { field_name: 'open_date', updated_by: 'SYSTEM' }]);
  assert.ok(lines.includes('TABLE ipos before=2 after=1'), lines.join('\n'));
  assert.ok(lines.some((l) => l.startsWith('TABLE identity_observations before=3 after=3')));
  assert.deepEqual(await sql('live', 'SELECT id, slug, hidden_by FROM ipos'), liveStart);

  // A trial record written after the copy survives the undo.
  await sql('test', `INSERT INTO identity_observations (kind, claim_key, observed_on, payload) VALUES ('EARLY_ROW', '9', '2026-12-29', '{}')`);
  assert.equal(await restore({ Client, testUrl: urls.test, backupDir: join(dir, 'backup'), log: quiet }), 0);
  const undone = await snapshot();
  assert.deepEqual(undone.early.filter((r) => r.claim_key !== '9'), start.early);
  assert.equal(undone.early.filter((r) => r.claim_key === '9').length, 1);
  assert.deepEqual({ ...undone, early: [] }, { ...start, early: [] });
  await sql('test', `DELETE FROM identity_observations WHERE claim_key = '9'`);
});

// The workflow's script itself, on a made-up deploy root over the same two databases and a local Redis.
const redisUrl = process.env.COPY_TEST_REDIS_URL ?? 'redis://127.0.0.1:6379';
const tool = fileURLToPath(new URL('../ops/staging-test-tools.sh', import.meta.url));
const LOCK = 'staging:lock:resource:scraper:cycle';
const redis = (...args) => spawnSync('redis-cli', ['-u', redisUrl, ...args], { encoding: 'utf8' }).stdout.trim();

function deployRoot(name, { live, target }) {
  const root = join(work, name);
  for (const [slot, url] of [['prod', live], ['staging', target]]) {
    mkdirSync(join(root, 'shared/env', slot), { recursive: true });
    writeFileSync(join(root, 'shared/env', slot, 'web.env.local'), `DATABASE_URL='${url}'\n`);
  }
  writeFileSync(join(root, 'shared/env/staging/scraper.env'), `REDIS_URL=${redisUrl}\n`);
  const run = (...args) => {
    const r = spawnSync('bash', [tool, ...args], {
      encoding: 'utf8',
      env: { ...process.env, ROOT: root, PG_FROM: fileURLToPath(new URL('../../packages/shared/package.json', import.meta.url)) },
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  return { root, run };
}

test('the script refuses a release hold, a running data job and wrong targets, then copies and can undo', { skip }, async () => {
  const start = await snapshot();
  const { root, run } = deployRoot('root', { live: urls.live, target: urls.test });
  redis('DEL', LOCK, 'staging:lock:resource:scraper:live');

  assert.equal(run('hold', 'release 9 proof').code, 0);
  for (const args of [['copy'], ['fault', 'skip', 'opening']]) {
    const r = run(...args);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /REFUSED: a release holds the test site: release 9 proof/);
  }
  assert.equal(run('lift').code, 0);

  redis('SET', LOCK, 'a-running-job', 'EX', '60');
  const busy = run('copy');
  assert.equal(busy.code, 1, busy.out);
  assert.match(busy.out, /a data job is running/);
  assert.equal(redis('GET', LOCK), 'a-running-job', 'another holder\'s lock is left alone');
  redis('DEL', LOCK);

  const wrong = deployRoot('wrong', { live: urls.live, target: urls.live }).run('copy');
  assert.equal(wrong.code, 1, wrong.out);
  assert.match(wrong.out, /not the test-site database/);
  assert.deepEqual(await snapshot(), start);

  redis('SET', 'staging:ipo:utazzo-services', 'stale');
  redis('SET', 'prod:ipo:utazzo-services', 'live-cache');
  const ok = run('copy');
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /COPY_VERDICT=DONE/);
  assert.equal((await snapshot()).ipos.length, 1);
  assert.equal(redis('EXISTS', 'staging:ipo:utazzo-services'), '0');
  assert.equal(redis('GET', 'prod:ipo:utazzo-services'), 'live-cache');
  assert.equal(redis('EXISTS', LOCK), '0', 'the job locks are released');
  redis('DEL', 'prod:ipo:utazzo-services');
  const [name] = readdirSync(join(root, 'shared/backups/staging-before-copy'));
  const kept = join(root, 'shared/backups/staging-before-copy', name);
  assert.ok(existsSync(join(kept, 'test-site-before.dump')));
  assert.ok(!existsSync(join(kept, 'live')), 'the exported live rows are not left on disk');

  const back = run('restore', name);
  assert.equal(back.code, 0, back.out);
  assert.deepEqual(await snapshot(), start);
});

test('a planted fault is listed, replaced by a hold, and only for a known job', { skip }, () => {
  const { run } = deployRoot('faults', { live: urls.live, target: urls.test });
  assert.equal(run('fault', 'skip', '../../x').code, 1);
  assert.equal(run('fault', 'fail', 'opening').code, 0);
  assert.match(run('status').out, /FAULT: opening fail \d+/);
  assert.match(run('hold', 'release').out, /FAULT: none waiting/);
});
