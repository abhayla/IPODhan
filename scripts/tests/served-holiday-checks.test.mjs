// E-holiday-api-check: market_holidays_served_matches_table compares what GET /api/market-holidays serves
// with the table. market_holidays_match_nse reads the table only, so a stale API cache passed it (PR 2173).
import test from 'node:test';
import assert from 'node:assert/strict';
import { SERVED_HOLIDAY_REQUESTS, fetchServedHolidays, judgeServedHolidays } from '../lib/served-holiday-checks.mjs';

const row = (date, description = 'Holi', exchange = 'BOTH', year = Number(date.slice(0, 4))) =>
  ({ date, description, exchange, type: 'TRADING', year });
const stored = [row('2026-03-03'), row('2026-12-25', 'Christmas')];
const TODAY = '2026-12-24';
const ok = (holidays) => ({ ok: true, holidays });
const good = [ok(stored), ok(stored), ok([stored[1]])];

test('the three requests are the default list, the year list and the upcoming list', () => {
  assert.deepEqual(SERVED_HOLIDAY_REQUESTS(2026).map((r) => r.path), [
    '/api/market-holidays', '/api/market-holidays?year=2026', '/api/market-holidays?upcoming=true',
  ]);
});

test('PASS when every served list equals the table', () => {
  assert.equal(judgeServedHolidays(stored, good, 2026, TODAY).status, 'PASS');
});

test('FAIL when the default list is the stale cached copy', () => {
  const stale = [row('2026-02-16', 'Typed by hand'), stored[1]];
  const v = judgeServedHolidays(stored, [ok(stale), good[1], good[2]], 2026, TODAY);
  assert.equal(v.status, 'FAIL');
  assert.equal(v.offenders.length, 1);
  assert.match(v.offenders[0], /^\/api\/market-holidays: /);
  assert.match(v.offenders[0], /1 not served \[2026-03-03 BOTH TRADING Holi\]/);
  assert.match(v.offenders[0], /1 not in the table \[2026-02-16/);
});

test('FAIL when the upcoming list still holds a passed holiday', () => {
  const v = judgeServedHolidays(stored, [good[0], good[1], ok(stored)], 2026, TODAY);
  assert.equal(v.status, 'FAIL');
  assert.match(v.offenders[0], /upcoming=true: 0 not served \[\]; 1 not in the table \[2026-03-03/);
});

test('UNVERIFIABLE, never PASS, when a request fails or the table is empty', () => {
  assert.equal(judgeServedHolidays(stored, [{ ok: false, cause: 'HTTP 500' }, good[1], good[2]], 2026, TODAY).status, 'UNVERIFIABLE');
  assert.equal(judgeServedHolidays([], good, 2026, TODAY).status, 'UNVERIFIABLE');
});

test('a mismatch wins over a second request that could not be read', () => {
  assert.equal(judgeServedHolidays(stored, [ok([]), { ok: false, cause: 'timeout' }, good[2]], 2026, TODAY).status, 'FAIL');
});

test('fetchServedHolidays reports the cause of a bad answer and never throws', async () => {
  const answers = [
    async () => ({ ok: true, json: async () => ({ holidays: stored }) }),
    async () => ({ ok: false, status: 502 }),
    async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNRESET' } }); },
  ];
  let i = 0;
  const got = await fetchServedHolidays('https://x.test', 2026, (...a) => answers[i++](...a));
  assert.deepEqual(got[0], ok(stored));
  assert.match(got[1].cause, /HTTP 502/);
  assert.match(got[2].cause, /ECONNRESET/);
});
