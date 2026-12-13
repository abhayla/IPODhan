// The class: a journal entry drizzle's migrate() will never apply because the database
// recorded a LATER date than the entry carries. Fixtures are the real ledgers read from
// production and staging on 2026-12-13 (schema-readings.yml Reading 4).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyJournal, journalWithHashes, parseReadingLog, refusalReason, report } from '../deploy/skipped-migrations.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, '..', '..', 'web', 'drizzle', 'migrations');
const ledger = (name) => parseReadingLog(fs.readFileSync(path.join(here, 'fixtures', 'migration-ledger', name), 'utf8'));
const entries = journalWithHashes(migrationsDir);

test('production ledger of 2026-12-13: exactly the three entries migrate() skips, none unknown', () => {
  const r = classifyJournal(entries, ledger('prod-2026-12-13.txt'));
  assert.equal(r.maxCreatedAt, 1789032000000);
  assert.deepEqual(r.skipped.map((e) => e.tag), [
    '20260908004955_left_loners',
    '20260909153933_sloppy_morph',
    '20260910043758_salty_shen',
  ]);
  assert.equal(r.unknownRecords.length, 0);
  assert.equal(refusalReason(r), null);
  // every skipped entry sits before every pending one, so applying them first restores journal order
  assert.ok(Math.max(...r.skipped.map((e) => e.idx)) < Math.min(...r.pending.map((e) => e.idx)));
});

test('staging ledger of 2026-12-13: nothing skipped, and the 78 entries it recorded are all still in the journal', () => {
  const r = classifyJournal(entries.slice(0, 78), ledger('staging-2026-12-13.txt'));
  assert.equal(r.skipped.length, 0);
  assert.equal(r.unknownRecords.length, 0);
  assert.equal(r.pending.length, 0);
});

test('a baseline:<tag> record counts as recorded', () => {
  const e = [{ idx: 0, tag: '0000_a', when: 10, hash: 'h0', sql: '' }, { idx: 1, tag: '0001_b', when: 20, hash: 'h1', sql: '' }];
  const r = classifyJournal(e, [{ hash: 'baseline:0000_a', createdAt: 10 }, { hash: 'h1', createdAt: 20 }]);
  assert.equal(r.skipped.length, 0);
  assert.equal(r.unknownRecords.length, 0);
});

test('an edited, already-applied file is refused, never run a second time', () => {
  const e = [{ idx: 0, tag: '0000_a', when: 10, hash: 'edited', sql: '' }, { idx: 1, tag: '0001_b', when: 20, hash: 'h1', sql: '' }];
  const r = classifyJournal(e, [{ hash: 'original', createdAt: 10 }, { hash: 'h1', createdAt: 20 }]);
  assert.equal(r.skipped.length, 1);
  assert.equal(r.unknownRecords.length, 1);
  assert.match(refusalReason(r), /cannot tell a never-applied migration from an edited one/);
});

test('an empty ledger skips nothing: every entry is pending for migrate() itself', () => {
  const r = classifyJournal(entries, []);
  assert.equal(r.maxCreatedAt, null);
  assert.equal(r.skipped.length, 0);
  assert.equal(r.pending.length, entries.length);
});

test('a raw Actions job log (timestamps, the echoed step script) parses to the same ledger', () => {
  const raw = ledger('prod-2026-12-13-raw-job-log.txt');
  assert.deepEqual(raw, ledger('prod-2026-12-13.txt'));
  assert.equal(raw.length, 34);
});

test('a truncated reading log is an error, not a short ledger', () => {
  assert.throws(() => parseReadingLog(`LEDGER_ROWS=2\nLEDGER_ROW 10 ${'a'.repeat(64)}\n`), /2 but 1/);
  assert.throws(() => parseReadingLog('nothing here'), /not a Reading 4 log/);
});

test('the report names every skipped entry (a bare count is not a reading)', () => {
  const text = report(classifyJournal(entries, ledger('prod-2026-12-13.txt')));
  assert.match(text, /SKIPPED=3/);
  assert.match(text, /SKIPPED_ENTRY idx=35 when=1788968373026 20260909153933_sloppy_morph/);
});
