// PR 1b: the nightly list names every live IPO with a value refused, missed or unread in its documents.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyGaps, formatGaps, rereadGaps, useScraperSwitches } from '../lib/document-value-gaps.mjs';
import { parseList, newOrGrown, overdueRereads, report, countBlankButPrinted, dailyLine, countPartYearCopies, partYearLine } from '../ops/document-gaps-new.mjs';

const fail = (o) => ({ slug: 'a-ltd', status: 'OPEN', table_name: 'ipos', field_name: 'face_value', rule_id: 'face_value_equity_enum', extracted_value: '710', cause: 'not an equity face value', ...o });

test('a rejected value is refused, a value never read is missed, an unprinted one is not listed', () => {
  const gaps = classifyGaps([
    fail({}),
    fail({ field_name: 'lead_managers', extracted_value: null, rule_id: 'lead_managers_not_found', cause: 'block not found' }),
    fail({ field_name: 'registrar', rule_id: 'NOT_PRINTED', extracted_value: null }),
  ], []);
  assert.deepEqual(gaps.map((g) => [g.field, g.kind]), [['ipos.face_value', 'refused'], ['ipos.lead_managers', 'missed']]);
});

test('a document that could not be read is listed as unread', () => {
  const gaps = classifyGaps([], [{ slug: 'b-ltd', status: 'UPCOMING', doc_type: 'RHP', extraction_status: 'MANUAL_REVIEW' }]);
  assert.deepEqual(gaps, [{ slug: 'b-ltd', status: 'UPCOMING', field: 'RHP', kind: 'unread', detail: 'MANUAL_REVIEW' }]);
});

test('the report counts each kind and names each row; an empty list says so', () => {
  const text = formatGaps(classifyGaps([fail({})], []));
  assert.match(text, /DOCUMENT_GAPS ipos=1 refused=1 missed=0 unread=0/);
  assert.match(text, /a-ltd \(OPEN\) refused ipos\.face_value: face_value_equity_enum: not an equity face value \[read: 710\]/);
  assert.match(formatGaps([]), /DOCUMENT_GAPS ipos=0 refused=0 missed=0 unread=0/);
});

test('a figure a read RHP or prospectus left blank is listed as missed (PR 2102 keeps it blank)', () => {
  const gaps = classifyGaps([], [], [
    { slug: 'c-ltd', status: 'OPEN', fiscal_year: 2026, basis: 'restated', revenue: '120.00', pat: null, eps_basic: null },
    { slug: 'd-ltd', status: 'UPCOMING', fiscal_year: null, basis: null, revenue: null, pat: null, eps_basic: null },
  ]);
  assert.deepEqual(gaps.map((g) => [g.slug, g.kind, g.field]), [
    ['c-ltd', 'missed', 'financial_statements FY2026/restated pat'],
    ['c-ltd', 'missed', 'financial_statements FY2026/restated eps_basic'],
    ['d-ltd', 'missed', 'financial_statements'],
  ]);
  assert.match(formatGaps(gaps), /ipos=2 refused=0 missed=3 unread=0/);
});

test('a blank EBITDA after the final document is listed (a figure held as misread is found here)', () => {
  const gaps = classifyGaps([], [], [{ slug: 'e-ltd', status: 'OPEN', fiscal_year: 2025, basis: 'RESTATED', revenue: '1', ebitda: null, pat: '1', eps_basic: '1' }]);
  assert.deepEqual(gaps.map((g) => g.field), ['financial_statements FY2025/RESTATED ebitda']);
});

test('a peer, risk or promoter table left empty by the final document is listed', () => {
  const gaps = classifyGaps([], [], [], [{ slug: 'f-ltd', status: 'UPCOMING', peers: '0', risks: '12', promoters: '0' }]);
  assert.deepEqual(gaps.map((g) => [g.field, g.kind]), [['peer_companies', 'missed'], ['promoters', 'missed']]);
});

test('second-site cross-check rows get their own kinds, never "refused"', () => {
  const row = (rule_id, field_name, extracted_value = null) =>
    fail({ table_name: 'financial_statements', field_name, rule_id, extracted_value, cause: 'why' });
  const gaps = classifyGaps(
    [row('SECOND_SITE_MISMATCH', 'ebitda', '39.48'), row('NEWER_DOCUMENT_MISSING', 'newer_periods'), row('SECOND_SITE_UNWITNESSED', 'unwitnessed')],
    []
  );
  assert.deepEqual(gaps.map((g) => g.kind), ['mismatch', 'newer_missing', 'unwitnessed']);
  assert.match(formatGaps(gaps), /mismatch=1 newer_missing=1 unwitnessed=1/);
  assert.match(formatGaps(gaps), /a-ltd \(OPEN\) mismatch financial_statements\.ebitda: SECOND_SITE_MISMATCH: why \[read: 39\.48\]/);
});

// E-doc-nightly-list-reader: only new or grown gaps of live IPOs are printed; a missing or old list is said.
const row = (slug, field_name, o = {}) => fail({ slug, field_name, rule_id: 'r', cause: 'why', ...o });
// The list exactly as the Actions log download gives it, after the echoed step script.
const log = (failures, unread = []) => ['\uFEFF2026-12-23T23:40:01.0000000Z \u001b[36;1mecho "UNMEASURED: echoed script"\u001b[0m',
  ...formatGaps(classifyGaps(failures, unread)).split('\n').map((l) => `2026-12-23T23:40:02.0000000Z ${l}\r`)].join('\n');
const doc = (slug) => ({ slug, status: 'UPCOMING', doc_type: 'RHP', extraction_status: 'FAILED' });
const NOW = new Date('2026-12-24T02:00:00Z');
const at = '2026-12-23T23:40:00Z';
const before = { at: '2026-12-22T23:40:00Z', log: log([row('a-ltd', 'face_value')], [doc('b-ltd')]) };

test('only entries that are new, or more frequent, are printed, and only for live IPOs', () => {
  const latest = log([row('a-ltd', 'face_value'), row('a-ltd', 'lot_size'), row('z-ltd', 'lot_size', { status: 'LISTED' })], [doc('b-ltd'), doc('b-ltd')]);
  const { code, text } = report([{ at, log: latest }, before], { now: NOW });
  assert.equal(code, 0);
  assert.match(text, /DOCUMENT GAPS: 2 new or grown, list of 2026-12-24 05:10 IST, since the list of 2026-12-23 05:10 IST/);
  assert.match(text, /a-ltd \(OPEN\) refused ipos\.lot_size: r: why \[read: 710\]/);
  assert.match(text, /b-ltd \(UPCOMING\) unread RHP \(was 1, now 2\): FAILED/);
  assert.doesNotMatch(text, /face_value|z-ltd/);
});

test('an unchanged list prints a zero line and nothing else', () => {
  const { code, text } = report([{ at, log: before.log }, before], { now: NOW });
  assert.equal(code, 0);
  assert.equal(text.split('\n').length, 1);
  assert.match(text, /0 new or grown/);
});

test('a missing list is never reported as nothing new', () => {
  assert.match(report([], { now: NOW }).text, /NOT CHECKED: list missing/);
  const unmeasured = { at, log: '2026-12-23T23:40:02.0000000Z UNMEASURED: the served release /x does not have the script yet' };
  const out = report([unmeasured, before], { now: NOW });
  assert.equal(out.code, 1);
  assert.match(out.text, /list missing in the run of 2026-12-24 05:10 IST: UNMEASURED: the served release/);
});

test('an old list is said to be old, and a cut list is unreadable', () => {
  const out = report([before], { now: NOW });
  assert.equal(out.code, 1);
  assert.match(out.text, /LIST IS OLD: the newest is from 2026-12-23 05:10 IST, 26 h ago/);
  assert.match(out.text, /no earlier list to compare/);
  assert.match(parseList(before.log.split('\n').slice(0, -1).join('\n')).problem, /cut: 1 of 2/);
});

test('an earlier run without a list is skipped, and a moved kind counts as new', () => {
  const out = report([{ at, log: before.log }, { at, log: 'nothing' }, before], { now: NOW });
  assert.match(out.text, /0 new or grown/);
  assert.equal(newOrGrown(parseList(log([row('a-ltd', 'face_value')])).entries, parseList(log([row('a-ltd', 'face_value', { extracted_value: null })])).entries).length, 1);
});

test('the daily reader reads every kind the list writer prints', () => {
  const rows = ['SECOND_SITE_MISMATCH', 'NEWER_DOCUMENT_MISSING', 'SECOND_SITE_UNWITNESSED']
    .map((rule_id) => fail({ rule_id, field_name: rule_id.toLowerCase(), cause: 'why' }));
  const parsed = parseList(formatGaps(classifyGaps(rows, [])));
  assert.deepEqual(parsed.entries.map((e) => e.kind), ['mismatch', 'newer_missing', 'unwitnessed']);
});

const liveIpo = (slug, parts = {}) => ({ slug, ipo: { id: slug, companyName: slug, lotSize: null, ...parts.ipo }, financialData: parts.financialData ?? null, ipoDetails: null, anchorInvestor: null });
const answers = (map) => async (id, table, _row, field) => map[`${id}|${table}.${field}`] ?? { outcome: 'NOT_AVAILABLE_YET' };

test('a field is counted only when it is blank here and the reader supplies it', async () => {
  const fields = ['ipos.lotSize', 'financial_data.netWorth'];
  const out = await countBlankButPrinted(
    [liveIpo('a'), liveIpo('b', { ipo: { lotSize: 100 }, financialData: { netWorth: '5' } }), liveIpo('c')],
    fields,
    answers({ 'a|ipos.lotSize': { outcome: 'SUPPLIED', value: 120 }, 'a|financial_data.netWorth': { outcome: 'SUPPLIED', value: 7 }, 'b|ipos.lotSize': { outcome: 'SUPPLIED', value: 1 }, 'c|ipos.lotSize': { outcome: 'SUPPLIED', value: 2 } })
  );
  assert.deepEqual(out, { ipos: 3, byField: { 'ipos.lotSize': 2, 'financial_data.netWorth': 1 }, failed: 0, asked: 4 });
});

test('the daily line passes only when both were checked and both are zero', () => {
  const clean = { ipos: 18, byField: {}, failed: 0, asked: 40 };
  assert.match(dailyLine({ code: 0, found: 0 }, clean), /^PASS: document gaps: 0 new or grown; blank although Chittorgarh prints a value: 0 on 18 live IPOs$/);
  assert.match(dailyLine({ code: 0, found: 2 }, clean), /^FAIL: document gaps: 2 new or grown/);
  assert.match(dailyLine({ code: 1, found: null }, clean), /^FAIL: document gaps: list not checked/);
  assert.match(dailyLine({ code: 0, found: 0 }, { ...clean, byField: { 'ipos.lotSize': 1, 'ipos.isin': 3 } }), /^FAIL: .*value: 4 on 18 live IPOs \(ipos\.isin 3, ipos\.lotSize 1\)$/);
  assert.match(dailyLine({ code: 0, found: 0 }, { ...clean, failed: 40 }), /^FAIL: .*NOT CHECKED \(40 of 40 reads failed\)/);
  assert.match(dailyLine({ code: 0, found: 0 }, { problem: 'site answered 502' }), /^FAIL: .*NOT CHECKED \(site answered 502\)/);
  assert.match(dailyLine({ code: 0, found: 0 }, { ...clean, ipos: 0, asked: 0 }), /^FAIL: .*NOT CHECKED \(no live IPO was read\)/);
});

// The workflow's own database guard, run as written: a stub `pg` answers current_database().
function runStep(databaseName, url) {
  const yml = readFileSync(new URL('../../.github/workflows/document-gaps-reading.yml', import.meta.url), 'utf8');
  const step = yml.split('        run: |\n')[1].split('\n\n  #')[0].replace(/^ {10}/gm, '');
  const root = mkdtempSync(join(tmpdir(), 'gaps-step-'));
  const release = join(root, 'current');
  mkdirSync(join(release, 'web'), { recursive: true });
  mkdirSync(join(release, 'scripts'));
  mkdirSync(join(release, 'node_modules', 'pg'), { recursive: true });
  writeFileSync(join(release, 'web', '.env.local'), `DATABASE_URL='${url}'\n`);
  writeFileSync(join(release, 'scripts', 'audit-document-value-gaps.mjs'), "console.log('LISTED');\n");
  writeFileSync(
    join(release, 'node_modules', 'pg', 'index.js'),
    `exports.Client = class { async connect() {} async end() {}
       async query() { return { rows: [{ db: '${databaseName}' }] }; } };\n`
  );
  const res = spawnSync('bash', ['-c', step], { encoding: 'utf8', env: { PATH: process.env.PATH, ROOT: root, SLOT: 'prod' } });
  rmSync(root, { recursive: true, force: true });
  return res;
}

test('workflow guard: the database itself names the slot, whatever the URL text ends with', () => {
  const res = runStep('ipodhan', 'postgresql://u:p@db.example/ipodhan?sslrootcert=/etc/ssl/ca.pem');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /LISTED/);
});

test('workflow guard: another database is refused before the list runs', () => {
  const res = runStep('ipodhan_staging', 'postgresql://u:p@db.example/ipodhan');
  assert.equal(res.status, 1);
  assert.match(res.stdout, /REFUSED: expected database ipodhan, connected to ipodhan_staging/);
  assert.doesNotMatch(res.stdout, /LISTED/);
});

const partYear = (over) => countPartYearCopies({
  rows: [{ id: '1', slug: 'a-ltd' }, { id: '2', slug: 'b-ltd' }, { id: '3', slug: 'old-ltd' }],
  resolve: async (id) => (id === '3' ? { status: 'not_found' } : { status: 'found', row: { verifierUrl: id } }),
  getPage: async (slug) => ({ financialData: slug === 'a-ltd' ? { netWorth: '12.00' } : { netWorth: '50.00' } }),
  readTable: async () => ({ periods: [] }),
  isCopy: (_table, _column, stored) => stored === '12.00',
  columns: ['netWorth'],
  day: 0,
  ...over,
});

test('a part-year figure on a listed page is counted, named and fails the daily line (OD-309)', async () => {
  const found = await partYear({});
  assert.deepEqual(found.copies, ['a-ltd netWorth 12.00']);
  assert.equal(partYearLine(found), 'part-year figures on listed pages: 1 (2 of 2 listed IPOs read today)');
  assert.match(dailyLine({ code: 0, found: 0 }, { ipos: 1 }, null, found), /^FAIL:.*part-year figures on listed pages: 1 /);
  assert.match(dailyLine({ code: 0, found: 0 }, { ipos: 1 }, null, { ...found, copies: [] }), /^PASS:/);
});

test('the daily slice rotates, and a part-year count that could not be taken is never zero', async () => {
  assert.deepEqual((await partYear({ day: 1, perDay: 1 })).copies, []);
  assert.deepEqual((await partYear({ day: 2, perDay: 1 })).copies.length, 1);
  const down = await partYear({ resolve: async () => ({ status: 'source_failed', cause: 'list 503' }) });
  assert.equal(partYearLine(down), 'part-year figures on listed pages: NOT CHECKED (list 503)');
  const unreadable = await partYear({ readTable: async () => { throw new Error('timeout'); } });
  assert.match(partYearLine(unreadable), /NOT CHECKED/);
});

test('OD-317: a waiting re-read is listed with why, and is overdue once a second daily list still has it', () => {
  const rows = [
    { slug: 'a', status: 'OPEN', doc_type: 'RHP', version: 'old' },
    { slug: 'b', status: 'LISTED', doc_type: 'PROSPECTUS', version: 'old', extraction_error: 'refetch_failed: 2026-12-24T00:00:00.000Z link_failed (HTTP 404)' },
    { slug: 'c', status: 'OPEN', doc_type: 'RHP', version: 'new' },
  ];
  const gaps = rereadGaps(rows, { needsReread: (_t, v) => v === 'old', hasFile: (r) => r.slug === 'a' });
  assert.deepEqual(gaps.map((g) => `${g.slug}: ${g.detail}`), [
    'a: waiting, file stored',
    'b: file purged, refetch_failed: 2026-12-24T00:00:00.000Z link_failed (HTTP 404)',
  ]);
  const { entries } = parseList(formatGaps(gaps));
  assert.equal(entries.length, 2);
  assert.deepEqual(newOrGrown(entries, []), []);
  assert.deepEqual(overdueRereads(entries, []), []);
  assert.deepEqual(overdueRereads(entries, entries).map((e) => e.slug), ['a', 'b']);
});

test('OD-317: the list reads the switches the scraper reads, not the web app values', () => {
  const env = { SLOT: 'staging', DATABASE_URL: 'db', ENABLE_DOC_ONLY_WEB: 'true', ENABLE_DOC_A: 'false' };
  useScraperSwitches(env, { ENABLE_DOC_A: 'true', DATABASE_URL: 'other' });
  assert.deepEqual(env, { SLOT: 'staging', DEPLOY_SLOT: 'staging', DATABASE_URL: 'db', ENABLE_DOC_A: 'true' });
});

// E-gap-check-log-read: the runner's gh refuses a job log with terminal colour codes unless told to print it.
// An older gh does not know that flag, so both are run.
for (const [name, refuses] of [['a gh that refuses escape sequences', true], ['a gh without the flag', false]]) {
  test(`the list is read from the job log with ${name}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'gaps-gh-'));
    writeFileSync(join(dir, 'log'), log([row('a-ltd', 'face_value')]));
    const flagCase = refuses
      ? `if [ "$3" != "--allow-escape-sequences" ]; then echo "the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway" >&2; exit 1; fi`
      : `if [ -n "$3" ]; then echo "unknown flag: $3" >&2; exit 1; fi`;
    writeFileSync(join(dir, 'gh'), `#!/bin/sh
case "$2" in
  */runs\\?*) echo '{"workflow_runs":[{"id":1,"created_at":"${new Date().toISOString()}"}]}' ;;
  */jobs) echo '{"jobs":[{"id":7}]}' ;;
  */jobs/7/logs) ${flagCase}
    cat '${join(dir, 'log')}' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
    const res = spawnSync(process.execPath, [fileURLToPath(new URL('../ops/document-gaps-new.mjs', import.meta.url))], {
      encoding: 'utf8', env: { PATH: `${dir}:${process.env.PATH}` },
    });
    rmSync(dir, { recursive: true, force: true });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /DOCUMENT GAPS: 1 new or grown/);
  });
}

test('D177: a re-read left for the consolidated scan is counted apart and is never overdue', () => {
  const rows = [
    { slug: 'current', status: 'OPEN', doc_type: 'RHP', version: 'old' },
    { slug: 'older', status: 'LISTED', doc_type: 'RHP', version: 'old' },
  ];
  const gaps = rereadGaps(rows, { needsReread: () => true, hasFile: () => true, inWindow: (r) => r.slug === 'current' });
  const list = formatGaps(gaps);
  assert.match(list, / reread=1 reread_older=1\n/);
  const { entries, problem } = parseList(list);
  assert.equal(problem, undefined);
  assert.deepEqual(overdueRereads(entries, entries).map((e) => e.slug), ['current']);
  assert.deepEqual(newOrGrown(entries, []), []);
});
