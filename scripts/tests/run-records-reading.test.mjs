// The run records reader (rows W1-01, W1-03): the log summary and the join counts, and the messages it depends on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogSummary, joinCounts, parseDays, sinceMs, cut } from '../ops/run-records-reading.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const app = (time, msg, extra = {}) => JSON.stringify({ level: 30, time, ...extra, msg });
const wake = (time, text) => `${time} scraper-wake: ${text}`;
const run = (lines, since = Date.parse('2026-12-26T18:30:00Z')) => {
  const s = createLogSummary(since);
  lines.forEach((l) => s.add(l));
  return s.report();
};

test('days outside 1 to 14 are refused', () => {
  assert.equal(parseDays(undefined), 7);
  for (const bad of ['0', '15', '2; rm -rf /']) assert.throws(() => parseDays(bad), /REFUSED/);
});

test('the window starts at IST midnight, not UTC midnight', () => {
  // 28 Dec 01:00 IST is 27 Dec in UTC.
  assert.equal(new Date(sinceMs(1, Date.parse('2026-12-27T19:30:00Z'))).toISOString(), '2026-12-27T18:30:00.000Z');
});

test('an end line without a job is matched to the start by its elapsed seconds, so 09:45 is answered per job', () => {
  const out = run([
    // Data job 09:30 IST to 09:50 IST, with a live wake finishing in between.
    wake('2026-12-27T04:00:00Z', 'wake-starting: job=data, lock x is free; starting a cycle'),
    wake('2026-12-27T04:05:00Z', 'wake-starting: job=live, lock y is free; starting a cycle'),
    wake('2026-12-27T04:07:00Z', 'wake-complete: the cycle finished cleanly. elapsed=120s ceiling=300s'),
    wake('2026-12-27T04:15:00Z', 'wake-skipped: job=opening - a cycle is already running and holds the lock'),
    wake('2026-12-27T04:20:00Z', 'wake-complete: the cycle finished cleanly. elapsed=1200s ceiling=1500s'),
  ]).join('\n');
  assert.match(out, /job=data started=1 complete=1 failed=0/);
  assert.match(out, /job=live started=1 complete=1/);
  assert.match(out, /job=opening started=0 .*skipped_on_lock=1 skipped_at=09:45/);
  assert.match(out, /DATA 2026-12-27 .*running_at_0945=YES \(09:30-09:50 complete\)/);
});

test('a day with no line says so, and a run with no end line is not called finished', () => {
  const out = run([
    wake('2026-12-27T04:00:00Z', 'wake-starting: job=data, lock x is free'),
    wake('2026-12-28T18:40:00Z', 'wake-starting: job=closed, lock x is free'),
  ]).join('\n');
  assert.match(out, /DATA 2026-12-27 00:00=no line; 08:00=no line; 14:00=no line; running_at_0945=UNKNOWN/);
  assert.match(out, /OPENING 2026-12-27 no line/);
  assert.match(out, /job=closed started=1 complete=0 .*no_end=1 .*at=00:10\(no end line\)/);
});

test('opening-day, final-subscription and closed lines are printed; a GMP line and an old line are not', () => {
  const out = run([
    app('2026-12-27T04:15:02.000Z', 'opening-day check: no IPO opens today (NSE 0 rows, BSE 3 rows checked)'),
    app('2026-12-28T04:15:02.000Z', 'Opening-day check: run complete', { openingToday: [{ companyName: 'Acme Ltd', status: 'OPEN' }], written: [], failures: [] }),
    app('2026-12-27T05:00:00.000Z', 'Final-subscription pass (OD-176): per-IPO outcomes', { items: [{ slug: 'acme', outcome: 'written' }] }),
    app('2026-12-27T17:00:00.000Z', 'closed-IPO job already ran tonight — 22:00 IST boundary already served'),
    app('2026-12-27T17:00:01.000Z', 'closed-IPO job: plan-then-walk complete for one IPO'),
    app('2026-12-27T17:00:02.000Z', 'post-listing price: GMP 12', { outcome: 'updated' }),
    app('2026-12-20T04:15:02.000Z', 'Opening-day check: run complete'),
  ]).join('\n');
  assert.match(out, /OPENING 2026-12-28 09:45 Opening-day check: run complete opening_today=\[Acme Ltd \(OPEN\)\]/);
  assert.match(out, /FINAL .*"outcome":"written"/);
  assert.match(out, /CLOSED_LOG 2026-12-27 22:30 x1 closed-IPO job already ran tonight/);
  assert.match(out, /COUNT 2026-12-27 closed: one IPO walked n=1/);
  assert.doesNotMatch(out, /gmp|2026-12-20/i);
});

test('join counts separate right, wrong, held and double pages', () => {
  const counts = joinCounts([
    { verdict: 'BIND a', correct: true, twins: 0 },
    { verdict: 'BIND b', correct: false, twins: 1 },
    { verdict: 'HOLD two_candidates', correct: false, twins: 0 },
    { verdict: 'BIND c', correct: null, twins: 0 },
    { verdict: 'OWN_PAGE', correct: false, twins: 0 },
    { verdict: 'OWN_PAGE', correct: null, twins: 0 },
  ]);
  assert.deepEqual(counts, { total: 6, right: 1, wrong: 1, unproven: 1, held: 3, double: 2 });
});

test('a connection string in an error is not printed', () => {
  assert.equal(cut('failed postgres://user:secret@host/db'), 'failed ***@host/db');
});

test('every message the workflow greps for is still logged by the code', () => {
  const index = read('scraper/src/index.ts');
  for (const m of ['opening-day check: no IPO opens today', 'Opening-day check: run complete', 'opening-day check skipped', 'closed-IPO job: run complete', 'closed-IPO job: plan-then-walk complete for one IPO']) assert.ok(index.includes(m), m);
  assert.ok(read('scraper/src/scheduler/final-subscription-pass.ts').includes('Final-subscription pass'));
  assert.ok(read('scraper/src/scrapers/listing-performance-updater.ts').includes('Listing day prices'));
  for (const m of ['wake-starting: job=', 'wake-skipped: job=', 'wake-complete:', 'wake-failed:', 'ceiling-tripped:']) assert.ok(read('scripts/scraper-wake.sh').includes(`log "${m}`), m);
  const recorder = read('scraper/src/services/identity-daily.ts');
  for (const m of ["kind: 'EARLY_ROW'", "kind: 'EARLY_BIND'", 'correct:', 'twins']) assert.ok(recorder.includes(m), m);
});

test('the database reading prints one RUN line per discovery and job run, oldest first (W1-21 judges J1, J4, J14, 1.13)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'run-records-'));
  mkdirSync(join(dir, 'node_modules/pg'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{}');
  // A stand-in pg: rows only for the run query, newest first as the SQL orders them.
  writeFileSync(join(dir, 'node_modules/pg/index.js'), `
    exports.Client = class {
      async connect() {} async end() {}
      async query(sql) {
        if (sql.includes('current_database')) return { rows: [{ db: 'ipodhan_staging' }] };
        if (sql.includes('KEY_PROOF') && sql.includes('DISTINCT ON')) return { rows: [{ slug: 'a-ltd', status: 'OPEN', payload: { proof: { verdict: 'HOLD', reason: 'COVER_MISSING' }, errors: [] } }] };
        if (sql.includes("step LIKE 'job:%'")) return { rows: [
          { at: '2026-12-29 14:00:05', step: 'job:data', status: 'ok', duration_ms: 900, reason: '' },
          { at: '2026-12-29 08:00:04', step: 'primarySourceDiscovery', status: 'failed', duration_ms: 12, reason: 'BSE did not answer' },
        ] };
        return { rows: [] };
      }
    };`);
  try {
    const out = execFileSync(process.execPath, [fileURLToPath(new URL('../ops/run-records-reading.mjs', import.meta.url)), 'db'], {
      encoding: 'utf8',
      env: { ...process.env, PG_FROM: join(dir, 'package.json'), EXPECT_DB: 'ipodhan_staging', DATABASE_URL: 'postgresql://x/y', DAYS: '2' },
    });
    assert.deepEqual(out.split('\n').filter((l) => l.startsWith('RUN ')), [
      'RUN 2026-12-29 08:00:04 primarySourceDiscovery failed 12 BSE did not answer',
      'RUN 2026-12-29 14:00:05 job:data ok 900 ',
    ]);
    // W3-02 (requirement 3.4): each recorded answer of the proof lookup is printed with its IPO.
    assert.match(out, /^KEY_PROOF_CURRENT lines=1 ipos=1$/m);
    assert.match(out, /^KEY_PROOF \{"slug":"a-ltd","status":"OPEN","proof":\{"verdict":"HOLD","reason":"COVER_MISSING"\},"errors":\[\]\}$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the two refused-date counters are counted and named by IPO', () => {
  const line = (time) => app(time, 'one-day window refused: stored dates and status kept', { counter: 'one_day_window_refused', slug: 'x-ltd', source: 'BSE' });
  const out = run([line('2026-12-29T05:00:00Z'), line('2026-12-29T05:30:00Z')]);
  assert.ok(out.some((l) => /^COUNT 2026-12-29 counter one_day_window_refused n=2 /.test(l)));
  assert.equal(out.filter((l) => l.startsWith('GUARD ') && l.includes('x-ltd')).length, 1);
});

test('a website status refused against the stored dates is counted and printed with what was refused', () => {
  const out = run([app('2026-12-29T05:00:00Z', 'website status refused: the stored bidding dates do not support it', { counter: 'website_status_ahead_of_dates', ipoId: 7, from: 'UPCOMING', to: 'CLOSED', source: 'CHITTORGARH', openDate: '2026-12-30', closeDate: '2027-01-02' })]);
  assert.ok(out.some((l) => /^COUNT 2026-12-29 counter website_status_ahead_of_dates n=1 /.test(l)));
  assert.match(out.find((l) => l.startsWith('GUARD ')), /"ipoId":7.*"from":"UPCOMING","to":"CLOSED".*"closeDate":"2027-01-02"/);
});

test('the KPI fill summary line is printed with its counts, and the workflow selects every line the reader handles', () => {
  const out = run([app('2026-12-29T18:31:00Z', 'kpi period fill complete', { candidates: 3, read: 2, stamped: 1, replaced: [{ slug: 'a-ltd', fields: ['roe'] }], unproven: 1, failed: ['b-ltd: timeout'], deferred: 1, systemicFailure: false })]);
  assert.match(out.join('\n'), /^KPI_FILL 2026-12-30 00:01 candidates=3 read=2 stamped=1 replaced=1 unproven=1 failed=1 deferred=1 systemic=false failures=\["b-ltd: timeout"\]$/m);
  assert.ok(read('scraper/src/services/kpi-period-fill.ts').includes("'kpi period fill complete'"));
  const pattern = new RegExp(/PATTERN='(.*)'$/m.exec(read('.github/workflows/run-records-readings.yml'))[1].replace('[[:space:]]', '\\s'));
  for (const c of ['one_day_window_refused', 'website_close_before_stored_open', 'website_status_ahead_of_dates']) assert.match(`{"counter":"${c}"}`, pattern);
  assert.match('{"msg":"kpi period fill complete"}', pattern);
});
