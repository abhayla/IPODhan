// Hidden IPOs (ipos.hidden_at set) answer 410 and are off every public page, so a nightly floor
// check must not count them (PR 1871 did this for audit-substance-plausibility.mjs; this is the
// floor's half). Static instrument: EVERY SQL literal in audit-detection-floor.mjs that reads FROM or
// JOINs `ipos` must mention hidden_at, unless it is in KEPT_ON_PURPOSE below with a reason. A new
// status-only or child-table query therefore fails here until it filters hidden rows or is justified.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'audit-detection-floor.mjs');
const source = readFileSync(FILE, 'utf8');

const KEPT_ON_PURPOSE = [
  ["FROM ipos WHERE status::text = 'DELISTED'", 'delisting-strike integrity is independent of visibility (OD-132)'],
  ['SELECT offering_type AS "offeringType", MAX(created_at) AS newest FROM ipos GROUP BY', 'pipeline liveness per offering type, not a reader-facing value'],
  ['FROM ipos WHERE id = ', 'single-row lookup by id'],
];

function ipoPopulationLiterals() {
  const out = [];
  for (const m of source.matchAll(/`([^`]*)`/g)) {
    const t = m[1];
    if (!/\b(FROM|JOIN)\s+ipos\b/i.test(t)) continue;
    const flat = t.replace(/\s+/g, ' ');
    if (KEPT_ON_PURPOSE.some(([frag]) => flat.includes(frag))) continue;
    out.push({ line: source.slice(0, m.index).split('\n').length, sql: flat.slice(0, 120), hasFilter: /hidden_at/.test(t) });
  }
  return out;
}

test('every query that reads ipos in the nightly floor excludes hidden rows (or is kept on purpose)', () => {
  const lits = ipoPopulationLiterals();
  assert.ok(lits.length > 20, `expected to find the floor's population queries, found ${lits.length}`);
  const missing = lits.filter((l) => !l.hasFilter).map((l) => `L${l.line}: ${l.sql}`);
  assert.deepEqual(missing, [], `population queries that still read hidden IPO rows:\n${missing.join('\n')}`);
});

test('the issue-size, fresh/OFS and lot-band checks named in E-floor-hidden-population filter hidden rows', () => {
  for (const marker of ['async function checkC()', 'async function checkC_freshOfsReconciliation()', 'async function checkD()']) {
    const start = source.indexOf(marker);
    assert.ok(start !== -1, `${marker} not found`);
    const body = source.slice(start, source.indexOf('\nasync function ', start + 10));
    assert.match(body, /hidden_at IS NULL/, `${marker} reads hidden IPO rows`);
  }
});

test('the hidden-row check itself still sees hidden rows', () => {
  const start = source.indexOf("no child row of a hidden IPO was written after its hidden_at");
  assert.ok(start !== -1);
  assert.match(source.slice(start, start + 1500), /WHERE hidden_at IS NOT NULL/);
});

test('the plan-stuck readers (pull_plan_stuck_reclaim, pull_plan_closed_ipo_unasked) skip hidden IPOs', () => {
  const start = source.indexOf('LEFT JOIN ipos i ON i.id = p.ipo_id\n      WHERE (\n        (p.state = \'NOT_AVAILABLE_YET\')');
  assert.ok(start !== -1, 'readUnclaimedNonTerminalRows query not found');
  assert.match(source.slice(start, start + 600), /i\.hidden_at IS NULL/);
});
