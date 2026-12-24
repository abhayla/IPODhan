// D52 / OD-262: the detection floor's count of Chittorgarh values in document-only columns only goes down.
// Rows are the shape of the real grouped field_sources read (staging, 23 Dec 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHITTORGARH_STORED_SQL, judgeDocumentOnlyChittorgarh } from '../lib/document-only-chittorgarh-checks.mjs';

const rule = JSON.parse(readFileSync(new URL('../../scraper/config/document-only-columns.json', import.meta.url), 'utf8'));
const rows = [
  { table_name: 'financial_data', field_name: 'roe', n: 266 },
  { table_name: 'ipos', field_name: 'companyDescription', n: 3 },
  { table_name: 'ipos', field_name: 'lotSize', n: 40 },
  { table_name: 'ipo_details', field_name: 'basisOfAllotmentDate', n: 9 },
];

test('counts only document-only columns; the first run records the baseline', () => {
  const r = judgeDocumentOnlyChittorgarh(rows, rule, undefined);
  assert.equal(r.status, 'PASS');
  assert.equal(r.count, 269);
  assert.equal(r.lowest, 269);
});

test('a count above the lowest seen fails, and stays failing', () => {
  const r = judgeDocumentOnlyChittorgarh(rows, rule, 268);
  assert.equal(r.status, 'FAIL');
  assert.equal(r.lowest, 268);
  assert.equal(judgeDocumentOnlyChittorgarh(rows, rule, r.lowest).status, 'FAIL');
});

test('a fall passes and lowers the baseline, to zero after the clearing run', () => {
  assert.deepEqual(
    [judgeDocumentOnlyChittorgarh(rows, rule, 4422).lowest, judgeDocumentOnlyChittorgarh([], rule, 269).lowest],
    [269, 0]
  );
});

test('before production serves the write refusal, growth is expected: no baseline is taken (W5)', () => {
  const r = judgeDocumentOnlyChittorgarh(rows, rule, 100, { refusalServed: false });
  assert.equal(r.status, 'PASS');
  assert.equal(r.lowest, undefined);
  assert.match(r.detail, /not yet served/);
  assert.equal(judgeDocumentOnlyChittorgarh(rows, rule, 268, { refusalServed: true }).status, 'FAIL');
  assert.equal(judgeDocumentOnlyChittorgarh(rows, rule, 268, { refusalServed: null }).status, 'FAIL');
});

test('a value the checked Chittorgarh fill wrote (D94) is not counted', () => {
  // Nor is the D107 blank: its record holds no value, only the one taken back.
  assert.match(CHITTORGARH_STORED_SQL, /data_lineage->>'method', ''\) NOT IN \('CHITTORGARH_VALUE_FILL', 'CHITTORGARH_PART_YEAR_BLANK'\)/);
});
