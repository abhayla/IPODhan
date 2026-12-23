// The machine-token proof workflow (admin-token-readings.yml) and the write-gate topic of scraper-log-readings.yml.
// Both run on a PUBLIC repo against the live VPS, so the safe shape is asserted here, not trusted: the token never reaches
// a log or a command line, writes are sent with empty bodies only, and the expected status of each probe matches the code.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const read = (p) => fs.readFileSync(path.join(DIR, p), 'utf8');
const TOKEN_WF = read('.github/workflows/admin-token-readings.yml');
const LOG_WF = read('.github/workflows/scraper-log-readings.yml');

const probes = [...TOKEN_WF.matchAll(/^\s+probe (\S+)\s+(\d{3}) (GET|POST|PATCH|DELETE)\s+(\S+)\s+('(?:[^']*)')\s+(yes|no)$/gm)]
  .map(([, label, want, method, route, body, auth]) => ({ label, want: Number(want), method, route, body, auth }));

test('the token proof sends the fixed probe list and nothing else', () => {
  assert.equal(probes.length, 8);
  assert.equal((TOKEN_WF.match(/^\s+probe \S+\s+\d{3} /gm) ?? []).length, probes.length, 'every probe line parses');
});

test('every write the token must not make is sent with an empty body and expects 403', () => {
  const writes = probes.filter((p) => p.method !== 'GET' && p.route !== '/api/admin/revalidate' && p.auth === 'yes');
  assert.deepEqual(writes.map((p) => p.route).sort(), [
    '/api/admin/overrides', '/api/admin/overrides', '/api/admin/rank-rules', '/api/admin/update-field', '/api/admin/update-field-record',
  ]);
  for (const w of writes) {
    assert.equal(w.want, 403, w.label);
    assert.equal(w.body, "'{}'", `${w.label} must send an empty object, never a value`);
  }
});

test('the two calls the scraper makes must still return 200, the revalidate with no slugs', () => {
  const reval = probes.find((p) => p.route === '/api/admin/revalidate');
  assert.equal(reval.want, 200);
  assert.equal(reval.body, `'{"slugs":[]}'`);
  const status = probes.find((p) => p.route === '/api/admin/scraper/status');
  assert.deepEqual([status.method, status.want], ['GET', 200]);
});

test('the no-token control expects 401 so a 403 above can only be the session rule', () => {
  const control = probes.filter((p) => p.auth === 'no');
  assert.equal(control.length, 1);
  assert.equal(control[0].want, 401);
});

test('the token is expanded only for its length, an emptiness check and the stdin header for curl', () => {
  const lines = TOKEN_WF.split('\n').filter((l) => !/^\s*#/.test(l));
  for (const l of lines) {
    const stripped = l.replaceAll('${#ADMIN_API_TOKEN}', '').replaceAll('${ADMIN_API_TOKEN:-}', '');
    if (!/\$\{?ADMIN_API_TOKEN\b/.test(stripped)) continue;
    assert.match(stripped, /printf 'header = "Authorization: Bearer %s"\\n' "\$ADMIN_API_TOKEN" \| curl -sS -K -/, `token used another way: ${l.trim()}`);
  }
  assert.ok(!/set -x|bash -x/.test(TOKEN_WF), 'no shell tracing, it would print the token');
  assert.ok(!/secrets\./.test(TOKEN_WF), 'the token is read from the slot env on the runner, never from Actions secrets');
});

test('the workflow is manual, read-only, slot-restricted and uses no tool the runner lacks', () => {
  assert.match(TOKEN_WF, /on:\n  workflow_dispatch:/);
  assert.match(TOKEN_WF, /options: \[staging, prod\]/);
  assert.ok(!/\b(jq|gh|python3?|yq|unzip)\b\s/.test(TOKEN_WF.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')));
});

test('scraper-log-readings write-gate topic is offered and reads the shadow summary and the rank-table error', () => {
  const options = LOG_WF.match(/options: \[(outage-visit[^\]]*)\]/)[1].split(',').map((s) => s.trim());
  assert.ok(options.includes('write-gate'));
  const pattern = LOG_WF.match(/write-gate\) PATTERN='([^']*)'/)[1];
  const re = new RegExp(pattern);
  for (const line of [
    '[write-gate shadow] would-refuse counts (log only, nothing blocked)',
    '[write-gate winner shadow] engine vs stored counts (log only, nothing changed)',
    '[write-gate shadow] gate internal errors this run',
    '"code":"RANK_RULES_UNAVAILABLE"',
  ]) assert.match(line, re, line);
  assert.ok(!re.test('[write-gate] something unrelated'));
});

test('scraper-log-readings extraction-blocked topic matches the document-cycle lines and nothing else', () => {
  assert.ok(LOG_WF.match(/options: \[(outage-visit[^\]]*)\]/)[1].split(',').map((s) => s.trim()).includes('extraction-blocked'));
  const re = new RegExp(LOG_WF.match(/extraction-blocked\) PATTERN='([^']*)'/)[1]);
  assert.match('extraction_blocked[parked_after_attempts] Acme Ltd(RHP): timeout', re);
  assert.match('extraction_blocked[ocr_unavailable]=3: acme-ltd beta-ltd', re);
  assert.ok(!re.test('extraction blocked'));
});

test('scraper-log-readings rank-order topic matches the trial and error lines of the source-order switch', () => {
  assert.ok(LOG_WF.match(/options: \[(outage-visit[^\]]*)\]/)[1].split(',').map((s) => s.trim()).includes('rank-order'));
  const re = new RegExp(LOG_WF.match(/rank-order\) PATTERN='([^']*)'/)[1]);
  for (const line of [
    '"msg":"[rank-order report] the owner\'s source order would decide differently (nothing changed)"',
    '"msg":"[rank-order report] the walk would ask in another order"',
    '"msg":"[rank-order] cannot order the walk; keeping the manifest order"',
  ]) assert.match(line, re, line);
  assert.ok(!re.test('rank order unrelated'));
});

test('scraper-log-readings rank-order-values topic keeps value differences and errors, not the walk-order lines', () => {
  assert.ok(LOG_WF.match(/options: \[(outage-visit[^\]]*)\]/)[1].split(',').map((s) => s.trim()).includes('rank-order-values'));
  const re = new RegExp(LOG_WF.match(/rank-order-values\) PATTERN='([^']*)'/)[1]);
  assert.match('"msg":"[rank-order report] the owner\'s source order would decide differently (nothing changed)"', re);
  assert.match('"msg":"[rank-order report] a document would not replace this exchange value"', re);
  assert.match('"msg":"[rank-order] cannot order the walk; keeping the manifest order"', re);
  assert.ok(!re.test('"msg":"[rank-order report] the walk would ask in another order"'));
});

test('scraper-log-readings bse-subscription topic keeps the SME demand table lines', () => {
  assert.ok(LOG_WF.match(/options: \[(outage-visit[^\]]*)\]/)[1].split(',').map((s) => s.trim()).includes('bse-subscription'));
  const re = new RegExp(LOG_WF.match(/bse-subscription\) PATTERN='([^']*)'/)[1]);
  for (const line of [
    '"msg":"BSE SME demand table read (book-built table had nothing)"',
    '"msg":"BSE SME demand table read failed"',
    '"msg":"subscription snapshot refused"',
    '"msg":"BSE subscription fetch failed"',
  ]) assert.match(line, re, line);
  assert.ok(!re.test('BSE list fetched'));
});
