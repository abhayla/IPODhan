import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageText, readSitePage, classify, FIELDS } from '../lib/page-completeness.mjs';
import { compare, counts, rowsFor, problems, mergedPrs, flagLines, snapshot, valueRows, valueCheck, falseAbsence, falseAbsenceRows } from '../lib/page-night.mjs';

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

// W12-01, requirement 12.7: the morning advert check reaches the run record and the tracker rows
function report(record, outcome = 'success') {
  const dir = fs.mkdtempSync(join(tmpdir(), 'night-'));
  const cur = join(dir, 'tonight');
  fs.mkdirSync(cur);
  fs.writeFileSync(join(cur, 'page-completeness.json'), JSON.stringify({ summary: { pagesRead: 1, currentIpos: 1, base: 'x' }, results: [] }));
  const args = ['--current', cur, '--out', join(dir, 'out'), '--opening-outcome', outcome];
  if (record) {
    fs.writeFileSync(join(dir, 'opening.json'), JSON.stringify(record));
    args.push('--opening', join(dir, 'opening.json'));
  }
  const r = spawnSync('node', [fileURLToPath(new URL('../page-night-report.mjs', import.meta.url)), ...args], { encoding: 'utf8' });
  return { status: r.status, result: JSON.parse(fs.readFileSync(join(dir, 'out/result.json'), 'utf8')), md: fs.readFileSync(join(dir, 'out/result.md'), 'utf8') };
}
const field = (name, status) => ({ field: name, status, shown: 'x', note: '' });
const opening = (...ipos) => ({ date: '2026-12-30', complete: true, ipos });

test('a difference or blank against the advert gets a tracker row and the record shows every field', () => {
  const r = report(opening(
    { slug: 'a', unread: null, fields: [field('price band', 'OK'), field('lot size', 'DIFFERS'), field('P/E', 'NOT CHECKED')] },
    { slug: 'b', unread: null, fields: [field('lot size', 'DIFFERS'), field('market cap', 'BLANK')] },
  ));
  assert.equal(r.status, 0);
  assert.deepEqual(r.result.newRows.map((x) => [x.id, x.allIpos]), [['E-npc-advert-lot-size-differs', ['a', 'b']], ['E-npc-advert-market-cap-blank', ['b']]]);
  assert.match(r.md, /a: price band OK, lot size DIFFERS, P\/E NOT CHECKED/);
});

test('an advert that cannot be read is a failed check with a row', () => {
  const r = report(opening({ slug: 'c', unread: 'no price band advert', fields: [] }));
  assert.equal(r.status, 2);
  assert.match(r.result.problems.join(), /advert.*c/);
  assert.equal(r.result.pagesOk, true);
  assert.deepEqual(r.result.newRows.map((x) => x.id), ['E-npc-advert-unread']);
});

test('no IPO opening is a pass; a check that did not run is not', () => {
  assert.equal(report(opening()).status, 0);
  for (const r of [report(null), report(opening(), 'failure')]) {
    assert.equal(r.status, 2);
    assert.match(r.result.problems.join(), /advert check did not finish/);
  }
});

test('the nightly run carries the advert check, and the report waits for it', () => {
  const workflow = fs.readFileSync(new URL('../../.github/workflows/page-completeness.yml', import.meta.url), 'utf8');
  assert.match(workflow, /opening-day-check\.py/);
  assert.match(workflow, /needs: \[probe, copies, adverts\]/);
  assert.match(workflow, /--opening-outcome "\$\{\{ needs\.adverts\.result \}\}"/);
});

test('rows read before the job was cut off are kept, and the run is red', () => {
  const r = report({ date: '2026-12-30', complete: false, ipos: [{ slug: 'a', unread: null, fields: [field('lot size', 'DIFFERS')] }] }, 'cancelled');
  assert.equal(r.status, 2);
  assert.match(r.result.problems.join(), /advert check did not finish/);
  assert.deepEqual(r.result.newRows.map((x) => x.id), ['E-npc-advert-lot-size-differs']);
});

// Requirement 12.6 / 10.4: the page says "Not stated in the offer document" while another source prints the value.
const SEGMENTS = [['mainboard', 'MAINBOARD'], ['nse-sme', 'SME'], ['bse-sme', 'SME']];
// The same path as the nightly run: the page's own wording or the API reason, then classify, then the list.
function claimNight(slug, segment, { cg = false, ipw = false, cgState = 'read', apiReason = 'NOT_IN_FILING', pageHtml = html } = {}) {
  const ours = readSitePage(pageText(pageHtml), '2026-12-24');
  const cell = { class: classify({ key: 'lotSize', ours: ours.lotSize, na: null, cg, ipw, apiReason }) };
  if (cell.class !== 'value') Object.assign(cell, { words: ours.lotSize.words, reason: apiReason, cg, ipowatch: ipw });
  return { results: [{ slug, segment, chittorgarh: cgState, fields: { lotSize: cell } }] };
}
const gone = blanked;
const said = html.replace(TILE, '<dt>Lot size</dt><dd>Not stated in the offer document</dd>');

for (const [slug, segment] of SEGMENTS) {
  test(`${slug}: a "Not stated" claim another source disproves is named`, () => {
    for (const pageHtml of [gone, said]) {
      const out = falseAbsence(claimNight(slug, segment, { cg: true, pageHtml }));
      assert.deepEqual(out.named, [{ slug, segment, field: 'lotSize', sources: ['Chittorgarh'] }]);
    }
    // the tile says it even if the API reason says otherwise
    assert.equal(falseAbsence(claimNight(slug, segment, { ipw: true, apiReason: null, pageHtml: said })).named[0].sources[0], 'ipowatch');
  });

  test(`${slug}: a true absence is not named; a source that is down is not named and is counted`, () => {
    assert.deepEqual(falseAbsence(claimNight(slug, segment, { pageHtml: gone })), { named: [], noOtherValue: 1, notChecked: 0 });
    for (const cgState of ['unread', 'no page']) {
      assert.deepEqual(falseAbsence(claimNight(slug, segment, { cgState, pageHtml: gone })), { named: [], noOtherValue: 0, notChecked: 1 });
    }
  });
}

test('only the "Not stated" claim is listed: a shown value or another reason is not', () => {
  assert.deepEqual(falseAbsence(claimNight('a', 'SME', { cg: true })).named, []);
  assert.deepEqual(falseAbsence(claimNight('a', 'SME', { cg: true, apiReason: 'UNCONFIRMED', pageHtml: gone })).named, []);
});

test('a row only when a claim is new; a standing one is not reported as new again', () => {
  const two = [...falseAbsence(claimNight('a', 'SME', { cg: true, pageHtml: gone })).named, ...falseAbsence(claimNight('b', 'SME', { cg: true, pageHtml: gone })).named];
  const rows = falseAbsenceRows([two[0]], two);
  assert.deepEqual(rows.map((r) => [r.id, r.newIpos, r.allIpos, r.count]), [['E-npc-lotSize-false-not-stated', ['b'], ['a', 'b'], 2]]);
  assert.deepEqual(falseAbsenceRows(two, two), []);
  assert.equal(falseAbsenceRows(undefined, two)[0].newIpos.length, 2);
});

test('the report writes the list, its rows and the job-log line, and keeps the night before out of the new ones', () => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'night-'));
  const [cur, prev, out] = ['tonight', 'previous', 'out'].map((n) => join(dir, n));
  for (const d of [cur, prev]) fs.mkdirSync(d);
  const current = { summary: { currentIpos: 1, pagesRead: 1 }, ...claimNight('a', 'SME', { cg: true, pageHtml: gone }) };
  fs.writeFileSync(join(cur, 'page-completeness.json'), JSON.stringify(current));
  const run = () => spawnSync(process.execPath, [fileURLToPath(new URL('../page-night-report.mjs', import.meta.url)), '--current', cur, '--previous', join(prev, 'page-completeness.json'), '--out', out], { encoding: 'utf8' });
  const read = () => JSON.parse(fs.readFileSync(join(out, 'result.json'), 'utf8'));
  const first = run();
  assert.match(first.stdout, /FALSE_ABSENCE \{"named":\[\{"slug":"a"/);
  assert.deepEqual(read().newRows.map((r) => r.id), ['E-npc-lotSize-false-not-stated']);
  assert.match(fs.readFileSync(join(out, 'result.md'), 'utf8'), /a: lotSize \(Chittorgarh shows a value\)/);
  fs.writeFileSync(join(prev, 'result.json'), JSON.stringify(read()));
  run();
  assert.deepEqual([read().newRows, read().falseAbsence.named.length], [[], 1]);
});

// Requirement 14.9: a value gone blank is added to the result the morning routine reads, and the step fails.
function goneReport(gone) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'gone-'));
  const score = join(dir, 'page-score.json');
  const result = join(dir, 'result.json');
  fs.writeFileSync(score, JSON.stringify({ goneBlank: { gone, missing: [] } }));
  fs.writeFileSync(result, JSON.stringify({ ok: true, problems: [], newRows: [] }));
  const script = fileURLToPath(new URL('../lib/page_gone_blank.py', import.meta.url));
  const run = spawnSync('python3', [script, 'report', score, result, '--mark'], { encoding: 'utf8' });
  return { status: run.status, result: JSON.parse(fs.readFileSync(result, 'utf8')), score: JSON.parse(fs.readFileSync(score, 'utf8')) };
}

test('a lost value reaches the RESULT_JSON line and turns the run red; no loss does neither', () => {
  const lost = { slug: 'mother-agri-food-ltd', cell: 'fin.total_income.FY2024', was: '87.81', since: '2027-01-01', cause: 'none', moved: false, reported: null };
  const red = goneReport([lost]);
  assert.equal(red.status, 1);
  assert.equal(red.result.ok, false);
  assert.deepEqual(red.result.newRows.map((r) => r.id), [`E-npc-gone-blank-mother-agri-food-ltd-${red.score.goneBlank.gone[0].reported.replaceAll('-', '')}`]);
  assert.match(red.result.newRows[0].title, /fin\.total_income\.FY2024 was "87\.81", blank since 1 Jan 2027 IST/);
  assert.match(red.score.goneBlank.gone[0].reported, /^\d{4}-\d{2}-\d{2}$/);
  const quiet = goneReport([]);
  assert.equal(quiet.status, 0);
  assert.deepEqual(quiet.result, { ok: true, problems: [], newRows: [] });
  const workflow = fs.readFileSync(new URL('../../.github/workflows/page-completeness.yml', import.meta.url), 'utf8');
  assert.match(workflow, /page_gone_blank\.py report [^\n]*\$MARK[\s\S]*echo "RESULT_JSON/);
  assert.match(workflow, /github\.event_name == 'schedule' && '--mark'/);
});
