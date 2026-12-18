// E-wf-reconcile-stale-check: self-test of the nightly check r_closed_row_reconcile_stale.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { evaluateClosedRowReconcileFreshness, RECONCILE_LEDGER_STEP, RECONCILE_STALE_AFTER_HOURS } from '../lib/closed-row-reconcile-freshness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const has = async () => true;
const rows = (r) => async () => [r];

test('the ledger step name equals the scraper constant that writes it', () => {
  const src = readFileSync(join(here, '../../scraper/src/scheduler/closed-row-reconcile.ts'), 'utf8');
  assert.equal(/CLOSED_ROW_RECONCILE_LEDGER_STEP = '([^']+)'/.exec(src)?.[1], RECONCILE_LEDGER_STEP);
});

test('the scraper writes one ledger row per attempt and drops the retry gap on success', () => {
  const index = readFileSync(join(here, '../../scraper/src/index.ts'), 'utf8');
  assert.match(index, /recordReconcileLedger\(reconcileOk/);
  assert.match(index, /clearAttemptGap\(redis, CLOSED_ROW_RECONCILE_JOB\)/);
});

test('FAIL when the last ok is older than the limit, naming the last ok time and the failed attempts since', async () => {
  const r = await evaluateClosedRowReconcileFreshness(rows({ last_ok: '2026-12-16T01:00:00Z', last_attempt: '2026-12-17T21:00:00Z', failed_since_ok: 4, ok_age_hours: RECONCILE_STALE_AFTER_HOURS + 0.5 }), has);
  assert.equal(r.status, 'FAIL');
  assert.match(r.detail, /2026-12-16T01:00:00\.000Z/);
  assert.match(r.detail, /4 failed attempt\(s\) since/);
});

test('FAIL when attempts exist but none ever succeeded', async () => {
  const r = await evaluateClosedRowReconcileFreshness(rows({ last_ok: null, last_attempt: '2026-12-17T21:00:00Z', failed_since_ok: 3, ok_age_hours: null }), has);
  assert.equal(r.status, 'FAIL');
  assert.match(r.detail, /no ok attempt on record/);
});

test('PASS inside the limit; PASS with a note when the slot never recorded a run; UNVERIFIABLE without the table', async () => {
  assert.equal((await evaluateClosedRowReconcileFreshness(rows({ last_ok: '2026-12-18T01:00:00Z', last_attempt: '2026-12-18T01:00:00Z', failed_since_ok: 0, ok_age_hours: 10 }), has)).status, 'PASS');
  assert.equal((await evaluateClosedRowReconcileFreshness(rows({ last_ok: null, last_attempt: null, failed_since_ok: 0, ok_age_hours: null }), has)).status, 'PASS');
  assert.equal((await evaluateClosedRowReconcileFreshness(rows({}), async () => false)).status, 'UNVERIFIABLE');
});
