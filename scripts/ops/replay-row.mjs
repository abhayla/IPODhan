// The stored row behind a replay (row E-replay-exchange-answers), TEST database only:
//   plan <case> <slug>  print the plan for one replay, after checking the case fits the IPO
//   save <plan>  <saved>  save the IPO's rows before the replayed run
//   mark <saved> <ran|failed>  set when the row is due to be put back
//   restore <saved> [--due]  put the saved rows back (with --due only when the time has come)
// Env: ROOT_DIR (the served test release) for scraper/.env, PG_FROM to load `pg`. Refused on any other database.
import { readFileSync, writeFileSync, renameSync, rmSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { NOTE_FIELDS } from './job-replay-exchange.mjs';

export const TEST_DATABASE = 'ipodhan_staging';
/** The replayed result stays visible this long after its run, then the next wake puts the row back. */
export const SHOW_SECONDS = 20 * 60;
/** Longer than the live job's 5-minute ceiling: a wake that was killed outright is still put back. */
export const MAX_SECONDS = 600;
export const CHILD_TABLES = ['ipo_details', 'field_sources', 'field_protection_metadata', 'ipo_source_keys', 'subscriptions'];

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const nowSeconds = () => Math.floor(Date.now() / 1000);
const writeJson = (file, value) => {
  writeFileSync(`${file}.new`, JSON.stringify(value));
  renameSync(`${file}.new`, file);
};

export function readEnvFile(text) {
  const env = {};
  for (const line of text.split('\n')) {
    const m = /^(DATABASE_URL|DATABASE_HOST|DATABASE_PORT|DATABASE_USER|DATABASE_PASSWORD|DATABASE_NAME|REDIS_URL)=(.*)$/.exec(line.trim());
    if (m) env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return env;
}

export async function assertTestDatabase(client) {
  const { rows } = await client.query('SELECT current_database() AS db');
  if (rows[0]?.db !== TEST_DATABASE) throw new Error(`REFUSED: connected to '${rows[0]?.db}', not the test database ${TEST_DATABASE}`);
}

export function buildPlan(caseName, cases, ipo, readSaved) {
  const spec = cases[caseName];
  if (!spec) throw new Error(`REFUSED: unknown case '${caseName}' (one of: ${Object.keys(cases).join(', ')})`);
  if (!ipo) throw new Error('REFUSED: no IPO with that slug on the test site');
  if (!ipo.bse_ipo_no) throw new Error(`REFUSED: ${ipo.slug} has no BSE issue number, so no BSE answer is read for it`);
  const want = spec.kind === 'demand' ? 'CLOSED' : 'OPEN';
  if (ipo.status !== want) throw new Error(`REFUSED: case '${caseName}' needs a ${want} IPO, ${ipo.slug} is ${ipo.status}`);
  if (spec.kind !== 'detail' && String(ipo.listing_exchanges ?? '').includes('NSE')) {
    throw new Error(`REFUSED: case '${caseName}' needs a BSE-only IPO; NSE would answer with the real values for ${ipo.slug}`);
  }
  const plan = { case: caseName, kind: spec.kind, slug: ipo.slug, ipoId: ipo.id, ipoNo: Number(ipo.bse_ipo_no) };
  if (spec.kind === 'board') Object.assign(plan, spec.remove ? { remove: true } : { endDays: spec.endDays });
  if (spec.kind === 'demand') plan.factor = spec.factor;
  if (spec.kind === 'detail') {
    const record = Object.values(readSaved(spec.from)).find((v) => Array.isArray(v) && v.length)[0];
    plan.fields = Object.fromEntries(NOTE_FIELDS.map((f) => [f, record[f] ?? '']));
  }
  return plan;
}

const columns = async (client, table) =>
  (await client.query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER' ORDER BY ordinal_position`,
    [table]
  )).rows.map((r) => `"${r.column_name}"`).join(', ');

// Rows travel as JSON text made by Postgres itself, so timestamps and decimals come back exactly as stored.
const readRows = async (client, table, key, id) =>
  (await client.query(`SELECT to_jsonb(t)::text AS r FROM ${table} t WHERE ${key} = $1 ORDER BY to_jsonb(t)::text`, [id])).rows.map((x) => x.r);

export async function snapshot(client, ipoId) {
  const saved = { ipos: await readRows(client, 'ipos', 'id', ipoId) };
  for (const table of CHILD_TABLES) saved[table] = await readRows(client, table, 'ipo_id', ipoId);
  return saved;
}

/** Puts changed tables back in one transaction. The IPO row is updated in place, never deleted. */
export async function restore(client, ipoId, saved) {
  const changed = [];
  await client.query('BEGIN');
  try {
    await client.query('SELECT id FROM ipos WHERE id = $1 FOR UPDATE', [ipoId]);
    const now = await snapshot(client, ipoId);
    if (now.ipos[0] !== saved.ipos[0]) {
      const cols = await columns(client, 'ipos');
      await client.query(`UPDATE ipos SET (${cols}) = (SELECT ${cols} FROM jsonb_populate_record(NULL::ipos, $2::jsonb)) WHERE id = $1`, [ipoId, saved.ipos[0]]);
      changed.push('ipos');
    }
    for (const table of CHILD_TABLES) {
      if (JSON.stringify(now[table]) === JSON.stringify(saved[table])) continue;
      const cols = await columns(client, table);
      await client.query(`DELETE FROM ${table} WHERE ipo_id = $1`, [ipoId]);
      for (const row of saved[table]) {
        await client.query(`INSERT INTO ${table} (${cols}) SELECT ${cols} FROM jsonb_populate_record(NULL::${table}, $1::jsonb)`, [row]);
      }
      changed.push(table);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
  return changed;
}

export const describe = (rows) => {
  const r = JSON.parse(rows.ipos[0] ?? '{}');
  const latest = rows.subscriptions.map((s) => JSON.parse(s)).sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp))).pop();
  return `status=${r.status} open=${r.open_date} close=${r.close_date} subscription=${latest?.total_subscription ?? 'none'} (${rows.subscriptions.length} rows)`;
};

async function connect(env) {
  const pg = createRequire(env.PG_FROM)('pg');
  const file = { ...readEnvFile(readFileSync(`${env.ROOT_DIR}/scraper/.env`, 'utf8')) };
  const get = (k) => env[k] || file[k];
  const client = new pg.Client({
    ...(get('DATABASE_URL')
      ? { connectionString: get('DATABASE_URL') }
      : { host: get('DATABASE_HOST'), port: Number(get('DATABASE_PORT') || 5432), user: get('DATABASE_USER'), password: get('DATABASE_PASSWORD'), database: get('DATABASE_NAME') }),
    options: '-c timezone=UTC',
  });
  await client.connect();
  await assertTestDatabase(client);
  return { client, redisUrl: get('REDIS_URL') };
}

/** Best effort: the restored row should not wait for a cache to expire. Keys carry the test slot's prefix. */
async function clearCaches(env, redisUrl, ipoId, slug) {
  if (!redisUrl) return;
  let redis;
  try {
    const Redis = createRequire(env.PG_FROM)('ioredis');
    redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, lazyConnect: true });
    await redis.connect();
    const patterns = [`ipo:id:${ipoId}`, `ipo:slug:${slug}`, `ipo:detail:${slug}`, 'ipo:list:*', 'ipo:search:*', `subscription:*:${ipoId}*`, `field-sources:*${ipoId}*`];
    for (const pattern of patterns) {
      const keys = await redis.keys(`staging:${pattern}`);
      if (keys.length) await redis.del(...keys);
    }
  } catch (error) {
    console.error(`cache not cleared (${error.message}); it expires by itself`);
  } finally {
    redis?.disconnect();
  }
}

export async function main(argv, env = process.env) {
  const [command, a, b] = argv;
  if (command === 'mark') {
    const saved = JSON.parse(readFileSync(a, 'utf8'));
    saved.restoreAfter = nowSeconds() + (b === 'ran' ? SHOW_SECONDS : 0);
    writeJson(a, saved);
    return 0;
  }
  if (command === 'restore') {
    if (!existsSync(a)) {
      if (b !== '--due') console.log('nothing to restore');
      return 0;
    }
    if (b === '--due' && JSON.parse(readFileSync(a, 'utf8')).restoreAfter > nowSeconds()) return 0;
  }
  const { client, redisUrl } = await connect(env);
  try {
    if (command === 'plan') {
      const cases = JSON.parse(readFileSync(new URL('./replay-cases.json', import.meta.url), 'utf8'));
      const ipo = (await client.query(
        'SELECT id, slug, status::text AS status, bse_ipo_no, listing_exchanges::text AS listing_exchanges FROM ipos WHERE slug = $1', [b])).rows[0];
      const plan = buildPlan(a, cases, ipo, (from) => JSON.parse(readFileSync(`${REPO}/${from}`, 'utf8')));
      console.log(JSON.stringify({ ...plan, until: Number(env.REPLAY_UNTIL) }));
    } else if (command === 'save') {
      const plan = JSON.parse(readFileSync(a, 'utf8'));
      if (existsSync(b)) throw new Error('REFUSED: an earlier replay has not been put back yet');
      const rows = await snapshot(client, plan.ipoId);
      if (!rows.ipos.length) throw new Error(`REFUSED: ${plan.slug} is not in the database`);
      writeJson(b, { ipoId: plan.ipoId, slug: plan.slug, case: plan.case, restoreAfter: nowSeconds() + MAX_SECONDS, rows });
      console.log(`saved ${plan.slug}: ${describe(rows)}`);
    } else if (command === 'restore') {
      const saved = JSON.parse(readFileSync(a, 'utf8'));
      const before = await snapshot(client, saved.ipoId);
      const changed = await restore(client, saved.ipoId, saved.rows);
      await clearCaches(env, redisUrl, saved.ipoId, saved.slug);
      rmSync(a);
      console.log(`restored ${saved.slug} after '${saved.case}': the replay left ${describe(before)}; now ${describe(saved.rows)}; tables put back: ${changed.join(', ') || 'none'}`);
    } else throw new Error(`REFUSED: unknown command '${command}'`);
    return 0;
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error.message);
      process.exit(1);
    }
  );
}
