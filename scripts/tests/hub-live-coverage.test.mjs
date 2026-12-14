import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { keepForHubYear, requiredOnHub, hubMissingRows, hubMissingLine } from '../lib/hub-live-coverage.mjs';

const table = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../lib/fixtures/hub-keep-table.json'), 'utf8')
);

for (const row of table.rows) {
  test(`keep and required: ${row.name}`, () => {
    assert.equal(keepForHubYear(row, table.year, true, table.todayIst), row.keep);
    assert.equal(requiredOnHub(row, table.todayIst), row.required ?? false);
  });
}

test('a kept in-year stuck CLOSED row is not required (Listed section is paginated)', () => {
  const stuck = table.rows.find((r) => r.name.startsWith('in-year closed with no close date'));
  assert.equal(keepForHubYear(stuck, table.year, true, table.todayIst), true);
  assert.equal(requiredOnHub(stuck, table.todayIst), false);
});

test('hubMissingRows names exactly the required slugs absent from the html', () => {
  const rows = table.rows.map((r, i) => ({ ...r, slug: `s${i}` }));
  const required = rows.filter((r) => r.required);
  const html = required.slice(1).map((r) => `<a href="/ipos/${r.slug}">x</a>`).join('');
  const missing = hubMissingRows(rows, html, table.todayIst);
  assert.deepEqual(missing.map((r) => r.slug), [required[0].slug]);
  assert.match(hubMissingLine('SME', missing[0]), /^HUB_MISSING SME s\d+ [A-Z]+ \d{4}-\d\d-\d\d\.\./);
});

test('a stale row the service drops never makes the check red', () => {
  const stale = { slug: 'stale', status: 'OPEN', openDate: '2025-09-01', closeDate: '2025-09-04' };
  assert.deepEqual(hubMissingRows([stale], '', table.todayIst), []);
});
