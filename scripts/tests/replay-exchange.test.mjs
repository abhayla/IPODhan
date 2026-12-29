// The replay tool (row E-replay-exchange-answers): only named BSE addresses change, the exchange note stays word for
// word, one plan has an end time, only a fitting IPO of the TEST database is accepted, and the saved rows come back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { namedAddress, editAnswer, install } from '../ops/job-replay-exchange.mjs';
import { buildPlan, assertTestDatabase, readEnvFile, restore, assertOwnCopy, CHILD_TABLES, main } from '../ops/replay-row.mjs';

const BSE = 'https://api.bseindia.com/BseIndiaAPI/api/';
const cases = JSON.parse(readFileSync(new URL('../ops/replay-cases.json', import.meta.url), 'utf8'));
const saved = (from) => JSON.parse(readFileSync(new URL(`../../${from}`, import.meta.url), 'utf8'));
const ipo = (over = {}) => ({ id: 'id-1', slug: 'x-ltd', status: 'OPEN', bse_ipo_no: 8100, listing_exchanges: '["BSE"]', ...over });
const detail = () => ({ IPONO_0: [{ IPO_NO: '8100', ScripName: 'X Limited', Issue_Period: '28 Dec 2026 to 31 Dec 2026', Price_Band: '10-11', Notes: '', Remarks: '', Public_Notices: '' }] });

test('only the named address of the named IPO is changed', () => {
  const plan = { kind: 'detail', ipoNo: 8100 };
  assert.equal(namedAddress(`${BSE}GetMkt_ISSUE_BBS_IPO/w?IPO_NO=8100`, plan), 'detail');
  for (const href of [
    `${BSE}GetMkt_ISSUE_BBS_IPO/w?IPO_NO=8101`, `${BSE}IPO_HomePageDetail/w`, 'https://www.nseindia.com/api/ipo-current-issue',
    `https://evil.example/BseIndiaAPI/api/GetMkt_ISSUE_BBS_IPO/w?IPO_NO=8100`,
  ]) assert.equal(namedAddress(href, plan), null, href);
  assert.equal(namedAddress(`${BSE}Pubissues_GetBkbldgCatdem_ng/w?IPO_NO=8100`, { kind: 'demand', ipoNo: 8100 }), 'demand');
  assert.equal(namedAddress(`${BSE}IPO_HomePageDetail/w`, { kind: 'board', ipoNo: 8100 }), 'board');
});

test('a note case: the saved note word for word, every other value the real one', () => {
  const plan = buildPlan('postponed-7794', cases, ipo(), saved);
  const real = detail();
  assert.equal(editAnswer(real, plan), 1);
  const row = real.IPONO_0[0];
  assert.equal(row.Notes, 'As informed by company mentioned issue of Dhanwel Hybrid Seeds Limited has been postponed');
  assert.equal(row.ScripName, 'Dhanwel Hybird Seeds Limited');
  assert.equal(row.Issue_Period, '28 Dec 2026 to 31 Dec 2026');
  assert.equal(row.Price_Band, '10-11');
  assert.equal(row.IPO_NO, '8100');
  assert.match(buildPlan('withdrawn-7799', cases, ipo(), saved).fields.Notes, /has been withdrawn$/);
});

test('board cases move the date or drop the row of that IPO only', () => {
  const board = () => ({ Table: [{ IPO_NO: 8100, End_Dt: '2026-12-31T00:00:00' }, { IPO_NO: 8101, End_Dt: '2026-12-31T00:00:00' }] });
  const moved = board();
  editAnswer(moved, buildPlan('date-moved', cases, ipo(), saved));
  assert.deepEqual(moved.Table.map((r) => r.End_Dt), ['2027-01-03T00:00:00', '2026-12-31T00:00:00']);
  const gone = board();
  editAnswer(gone, buildPlan('missing-from-list', cases, ipo(), saved));
  assert.deepEqual(gone.Table.map((r) => r.IPO_NO), [8101]);
});

test('a lower final total lowers bids and times, never the shares offered', () => {
  const json = { table2: [{ col2: 'Category', col3: 'Offered', col4: 'Bid', col5: 'Times' }, { col2: 'Total', col3: '1000', col4: '5,000', col5: '5.00' }] };
  assert.equal(editAnswer(json, buildPlan('lower-final-total', cases, ipo({ status: 'CLOSED' }), saved)), 1);
  assert.deepEqual(json.table2[1], { col2: 'Total', col3: '1000', col4: '4500', col5: '4.50' });
});

test('an IPO that does not fit the case is refused', () => {
  assert.throws(() => buildPlan('postponed-7794', cases, ipo({ status: 'LISTED' }), saved), /needs a OPEN IPO/);
  assert.throws(() => buildPlan('postponed-7794', cases, ipo({ bse_ipo_no: null }), saved), /no BSE issue number/);
  assert.throws(() => buildPlan('date-moved', cases, ipo({ listing_exchanges: '["NSE","BSE"]' }), saved), /BSE-only/);
  assert.throws(() => buildPlan('nope', cases, ipo(), saved), /unknown case/);
});

test('the preload is inert outside the test slot and after its end time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'replay-'));
  const plan = join(dir, 'plan.json');
  writeFileSync(plan, JSON.stringify({ case: 'missing-from-list', kind: 'board', ipoNo: 8100, remove: true, until: 1000 }));
  assert.equal(install({ DEPLOY_SLOT: 'prod', REPLAY_PLAN: plan }), false);
  assert.equal(install({ DEPLOY_SLOT: 'staging' }), false);
  const original = globalThis.fetch;
  const board = JSON.stringify({ Table: [{ IPO_NO: 8100 }] });
  try {
    for (const [now, rows] of [[999_000, 0], [1_000_000, 1]]) {
      globalThis.fetch = async () => new Response(board);
      install({ DEPLOY_SLOT: 'staging', REPLAY_PLAN: plan }, () => now);
      assert.equal((await (await fetch(`${BSE}IPO_HomePageDetail/w`)).json()).Table.length, rows);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test('any database but the test one is refused', async () => {
  const db = (name) => ({ query: async () => ({ rows: [{ db: name }] }) });
  await assert.rejects(assertTestDatabase(db('ipodhan')), /REFUSED: connected to 'ipodhan'/);
  await assertTestDatabase(db('ipodhan_staging'));
  assert.deepEqual(readEnvFile('A=1\nDATABASE_URL="postgresql://u@h/ipodhan_staging"\n'), { DATABASE_URL: 'postgresql://u@h/ipodhan_staging' });
});

test('restore updates the IPO row in place and replaces only the changed tables', async () => {
  const log = [];
  const now = { ipos: ['{"status":"POSTPONED"}'], field_sources: ['{"v":2}'] };
  const client = {
    query: async (sql, params) => {
      log.push(sql);
      const table = /FROM (\w+) t WHERE/.exec(sql)?.[1];
      if (table) return { rows: (now[table] ?? []).map((r) => ({ r })) };
      return { rows: sql.includes('information_schema') ? [{ column_name: 'a' }] : [] };
    },
  };
  const saved = { ipos: ['{"status":"OPEN"}'], ipo_details: [], field_sources: ['{"v":1}'], field_protection_metadata: [], ipo_source_keys: [], subscriptions: [] };
  assert.deepEqual(await restore(client, 'id-1', saved), ['ipos', 'field_sources']);
  assert.ok(!log.some((s) => /DELETE FROM ipos\b/.test(s)));
  assert.equal(log.filter((s) => s.startsWith('DELETE FROM')).length, 1);
  assert.equal(log.at(-1), 'COMMIT');
});

test('a row is not due before its time, and a failed run is due at once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'replay-'));
  const file = join(dir, 'saved.json');
  writeFileSync(file, '{}');
  await main(['mark', file, 'ran']);
  assert.equal(await main(['restore', file, '--due'], {}), 0); // no database is asked
  assert.ok(existsSync(file));
  await main(['mark', file, 'failed']);
  assert.ok(JSON.parse(readFileSync(file, 'utf8')).restoreAfter <= Date.now() / 1000);
});

test('a database that is not named as the test one is refused, also a blank or missing name', async () => {
  for (const rows of [[{ db: 'ipodhan' }], [{ db: 'postgres' }], [{ db: '' }], [{}], []]) {
    await assert.rejects(assertTestDatabase({ query: async () => ({ rows }) }), /REFUSED/);
  }
});

test('on another database nothing is read or written past the name check', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'replay-'));
  mkdirSync(join(dir, 'node_modules/pg'), { recursive: true });
  mkdirSync(join(dir, 'scraper'));
  writeFileSync(join(dir, 'scraper/.env'), 'DATABASE_URL=postgresql://u@h/x\n');
  writeFileSync(join(dir, 'package.json'), '{}');
  writeFileSync(join(dir, 'node_modules/pg/index.js'), `
    const fs = require('node:fs');
    exports.Client = class {
      async connect() {} async end() {}
      async query(sql) { fs.appendFileSync(__dirname + '/sql.log', sql + '\\n'); return { rows: [{ db: 'ipodhan' }] }; }
    };`);
  const plan = join(dir, 'plan.json');
  writeFileSync(plan, JSON.stringify({ ipoId: 'id-1', slug: 'x-ltd' }));
  await assert.rejects(main(['save', plan, join(dir, 'saved.json')], { PG_FROM: join(dir, 'package.json'), ROOT_DIR: dir }), /REFUSED/);
  assert.equal(readFileSync(join(dir, 'node_modules/pg/sql.log'), 'utf8'), 'SELECT current_database() AS db\n');
  assert.ok(!existsSync(join(dir, 'saved.json')));
});

test('without a saved copy nothing happens, and only a whole copy of one IPO is put back', async () => {
  assert.equal(await main(['restore', join(tmpdir(), 'no-such-replay-copy.json')], {}), 0); // no database is asked
  const rows = Object.fromEntries(CHILD_TABLES.map((t) => [t, ['{"ipo_id":"id-1"}']]));
  const copy = { ipoId: 'id-1', rows: { ...rows, ipos: ['{"id":"id-1"}'] } };
  assertOwnCopy(copy);
  for (const bad of [
    {}, { ipoId: 'id-1' }, { ...copy, rows: { ...copy.rows, ipos: [] } }, { ...copy, rows: { ...copy.rows, ipos: ['{"id":"id-2"}'] } },
    { ...copy, rows: { ...copy.rows, ipo_details: ['{"ipo_id":"id-2"}'] } }, { ...copy, rows: { ...copy.rows, subscriptions: undefined } },
  ]) assert.throws(() => assertOwnCopy(bad), /REFUSED/);
});

test('only the test-site wake and the manual test-site workflow call the row tool, which holds three row writes', () => {
  const root = new URL('../../', import.meta.url);
  const files = ['scripts', '.github'].flatMap((top) => readdirSync(new URL(`${top}/`, root), { recursive: true })
    .map((f) => `${top}/${String(f).replaceAll('\\', '/')}`))
    .filter((f) => /\.(sh|mjs|js|ts|yml|yaml)$/.test(f) && !f.includes('/tests/') && !f.includes('node_modules'));
  const callers = (needle) => files.filter((f) => !f.endsWith(needle) && readFileSync(new URL(f, root), 'utf8').replace(/^\s*(#|\/\/).*$/gm, '').includes(needle)).sort();
  assert.deepEqual(callers('replay-row.mjs'), ['scripts/ops/staging-test-tools.sh', 'scripts/scraper-wake.sh']);
  assert.deepEqual(callers('staging-test-tools.sh'), ['.github/workflows/staging-test-fault.yml']);
  const workflow = readFileSync(new URL('.github/workflows/staging-test-fault.yml', root), 'utf8');
  assert.doesNotMatch(workflow, /^\s*(schedule|push|pull_request|workflow_run|workflow_call):/m);
  assert.match(readFileSync(new URL('scripts/scraper-wake.sh', root), 'utf8'), /REPLAY_DIR="\$\(test_replay_dir /);
  const tool = readFileSync(new URL('scripts/ops/replay-row.mjs', root), 'utf8');
  assert.equal(tool.match(/\b(INSERT INTO|UPDATE|DELETE FROM) (\$\{table\}|\w+)/g).filter((w) => !w.startsWith('SELECT')).length, 3);
});
