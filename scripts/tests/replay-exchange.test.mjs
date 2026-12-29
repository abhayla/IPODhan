// The replay tool (row E-replay-exchange-answers): only named BSE addresses change, the exchange note stays word for
// word, one plan has an end time, only a fitting IPO of the TEST database is accepted, and the saved rows come back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { namedAddress, editAnswer, install } from '../ops/job-replay-exchange.mjs';
import { buildPlan, assertTestDatabase, readEnvFile, restore, main } from '../ops/replay-row.mjs';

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
