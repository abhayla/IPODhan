import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pageText, readSitePage, classify, FIELDS } from '../lib/page-completeness.mjs';
import { compare, counts, rowsFor, problems, mergedPrs, flagLines, snapshot, valueRows, valueCheck } from '../lib/page-night.mjs';

const html = fs.readFileSync(new URL('./fixtures/page-completeness/site-atomberg.html', import.meta.url), 'utf8');
const TILE = '<dt>Lot size</dt><dd>118 shares</dd>';
assert.ok(html.includes(TILE), 'the fixture has the lot size tile these tests blank');
const blanked = html.replace(TILE, '<dt>Lot size</dt><dd>Not available yet</dd>');

// The same real path as the nightly run: page HTML -> readSitePage -> classify -> compare.
function night(pageHtml, detail = {}) {
  const ours = readSitePage(pageText(pageHtml), '2026-12-24');
  const fields = Object.fromEntries(FIELDS.map((f) => [f.key, { class: classify({ key: f.key, ours: ours[f.key], na: null }) }]));
  return { summary: { currentIpos: 1, pagesRead: 1 }, results: [{ slug: 'atomberg', fields, snapshot: snapshot(detail) }] };
}

test('a value made blank on the page is reported, with a tracker row', () => {
  const diff = compare(night(html), night(blanked));
  assert.deepEqual(diff.becameBlank.map((c) => c.field), ['lotSize']);
  const rows = rowsFor(diff.newFailures, night(blanked));
  assert.deepEqual(rows.map((r) => [r.id, r.newIpos, r.count]), [['E-npc-lotSize-no-proof', ['atomberg'], 1]]);
});

test('the reverse is reported as filled, and an unchanged night is quiet', () => {
  assert.deepEqual(compare(night(blanked), night(html)).filled.map((c) => c.field), ['lotSize']);
  const same = compare(night(html), night(html));
  assert.equal(same.becameBlank.length + same.filled.length + same.changed.length + same.newFailures.length, 0);
});

test('a changed or removed stored value is listed; timestamps are not', () => {
  const diff = compare(
    night(html, { ipo: { lotSize: 100, faceValue: 10, updatedAt: '1' } }),
    night(html, { ipo: { lotSize: 200, faceValue: null, updatedAt: '2' } }),
  );
  assert.deepEqual(diff.changed.map((c) => [c.key, c.from, c.to]), [['ipo.lotSize', '100', '200'], ['ipo.faceValue', '10', null]]);
});

test('the first night has no baseline, so nothing is new', () => {
  const diff = compare(null, night(html));
  assert.equal(diff.baseline, false);
  assert.equal(diff.newFailures.length, 0);
  const t = counts(night(html)).total;
  assert.equal(t.shown + t.proven + t.unproven + t.unmeasured, FIELDS.length);
});

test('a missing or short run is a failure', () => {
  assert.deepEqual(problems(null, null), ['the check produced no report']);
  assert.match(problems(null, { summary: { currentIpos: 56, pagesRead: 55 } })[0], /55 of 56/);
  assert.match(problems({ summary: { pagesRead: 56 } }, { summary: { currentIpos: 10, pagesRead: 10 } })[0], /night before/);
  assert.deepEqual(problems({ summary: { pagesRead: 56 } }, { summary: { currentIpos: 56, pagesRead: 56 } }), []);
});

test('not-live readings: PR numbers from git subjects, switches from the pre-flight log', () => {
  assert.deepEqual(mergedPrs(['Merge pull request #2210 from a/b', 'fix: x (#2198)', 'docs: see #3']), [2198, 2210]);
  assert.deepEqual(flagLines('2026 FLAG_DIFFERS ENABLE_X staging=on prod=off\n echo "FLAG_DIFFERS"\nok'), ['FLAG_DIFFERS ENABLE_X staging=on prod=off']);
});

const flag = (slug) => ({ slug, key: 'ipo.faceValue', verdict: 'wrong', source: 'RHP page 1' });

test('a value newly judged wrong gets a row carrying every IPO now flagged', () => {
  const rows = valueRows([flag('a')], { state: 'checked', flagged: [flag('a'), flag('b')] });
  assert.deepEqual(rows.map((r) => [r.id, r.newIpos, r.count]), [['E-npc-value-ipo-faceValue-wrong', ['b'], 2]]);
  assert.deepEqual(valueRows(null, { state: 'checked', flagged: [flag('a')] }), []);
});

test('a gap on several IPOs keeps its total when one more joins', () => {
  const three = { results: ['a', 'b', 'c', 'd'].map((slug) => ({ slug, fields: { lotSize: { class: 'fail_no_proof' } } })) };
  const [row] = rowsFor([{ slug: 'd', field: 'lotSize', class: 'fail_no_proof' }], three);
  assert.deepEqual([row.count, row.newIpos], [4, ['d']]);
});

test('a value check that read too few offer documents is not a check', () => {
  const report = (ipoWithoutDocument) => ({ summary: { comparedIpos: 56, ipoWithoutDocument }, rows: [] });
  assert.equal(valueCheck(report(9)).state, 'checked');
  assert.match(valueCheck(report(20)).why, /20 of 56/);
  assert.equal(valueCheck(null).state, 'not checked');
});

test('the job log carries the result, since the morning routine cannot download the artifact', () => {
  const workflow = fs.readFileSync(new URL('../../.github/workflows/page-completeness.yml', import.meta.url), 'utf8');
  assert.match(workflow, /echo "RESULT_JSON \$\(jq -c '\{generatedAt,ok,problems,versions,newRows,total:\.counts\.total\}' tonight\/result\.json\)"/);
});
