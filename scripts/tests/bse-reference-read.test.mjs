// Tests for scripts/ops/bse-reference-read.mjs (tracker row B20b). The BSE rows are real detail answers read from the
// VPS runner on 14 Dec 2026 (probe runs 49271475148 and 49272931739), trimmed to the fields the reader uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIssuePeriod, parsePriceBand, compareBseToSite, nameKey, judge, parseBseBody, istDate, noteLines, FIELDS } from '../ops/bse-reference-read.mjs';

const INTEGRIS = { IPO_NO: '8118', Issue_Period: '04 Dec 2026 to 08 Dec 2026', Price_Band: '450.00-473.00', Market_Lot: '31', Post_Issue_Modification: '' };
const ANTALA = {
  IPO_NO: '8070',
  Issue_Period: '29 Oct 2026 to 05 Nov 2026|Issue is extended from 02nd November 2026 to 05th November 2026.',
  Price_Band: '62.00-66.00', Market_Lot: '2000', Post_Issue_Modification: '',
};
const siteIntegris = { slug: 'integris-medtech-ltd', openDate: '2026-12-04', closeDate: '2026-12-08', priceRangeMin: 450, priceRangeMax: 473, lotSize: 31 };
const siteAntala = { slug: 'antala-industries-ltd', openDate: '2026-10-29', closeDate: '2026-11-05', priceRangeMin: 62, priceRangeMax: 66, lotSize: 2000 };

test('parseIssuePeriod reads a plain period, an extended period, and refuses garbage', () => {
  assert.deepEqual(parseIssuePeriod(INTEGRIS.Issue_Period), { open: '2026-12-04', close: '2026-12-08', extended: false });
  assert.deepEqual(parseIssuePeriod(ANTALA.Issue_Period), { open: '2026-10-29', close: '2026-11-05', extended: true });
  for (const bad of ['', null, undefined, 'TBA', '08 Dec 2026 to 04 Dec 2026', '04 Foo 2026 to 08 Dec 2026', 42]) assert.equal(parseIssuePeriod(bad), null, String(bad));
});

test('parsePriceBand reads a band, a single price, and refuses blank or garbage', () => {
  assert.deepEqual(parsePriceBand('450.00-473.00'), { min: 450, max: 473 });
  assert.deepEqual(parsePriceBand('100.00'), { min: 100, max: 100 });
  for (const bad of ['', '  ', null, 'TBA', '473.00-450.00', '0-0', 'abc-def']) assert.equal(parsePriceBand(bad), null, String(bad));
});

test('a matching row has no difference and no skipped field', () => {
  const r = compareBseToSite(siteIntegris, INTEGRIS);
  assert.deepEqual(r.diffs, []);
  assert.deepEqual(r.skipped, []);
  assert.equal(r.extended, false);
});

test('one DIFFER per changed field, with both values', () => {
  const r = compareBseToSite({ ...siteIntegris, closeDate: '2026-12-09', priceRangeMax: 480, lotSize: null }, INTEGRIS);
  assert.deepEqual(r.diffs.map((d) => d.field).sort(), ['closeDate', 'lotSize', 'priceRangeMax']);
  assert.deepEqual(r.diffs.find((d) => d.field === 'closeDate'), { field: 'closeDate', site: '2026-12-09', bse: '2026-12-08' });
  assert.deepEqual(r.diffs.find((d) => d.field === 'lotSize'), { field: 'lotSize', site: null, bse: 31 });
});

test('a blank BSE field is skipped, never a difference', () => {
  const r = compareBseToSite({ ...siteIntegris, priceRangeMax: null }, { ...INTEGRIS, Price_Band: '' });
  assert.deepEqual(r.diffs, []);
  assert.deepEqual(r.skipped.sort(), ['priceRangeMax', 'priceRangeMin']);
});

test('an extended issue: the current close is compared, the old close is a DIFFER', () => {
  const ok = compareBseToSite(siteAntala, ANTALA);
  assert.deepEqual(ok.diffs, []);
  assert.equal(ok.extended, true);
  const stale = compareBseToSite({ ...siteAntala, closeDate: '2026-11-02' }, ANTALA);
  assert.deepEqual(stale.diffs, [{ field: 'closeDate', site: '2026-11-02', bse: '2026-11-05' }]);
});

test('Post_Issue_Modification text is returned for an INFO line', () => {
  assert.equal(compareBseToSite(siteIntegris, { ...INTEGRIS, Post_Issue_Modification: ' Revised price band ' }).modification, 'Revised price band');
});

const base = { siteReadable: true, withNo: 10, read: 10, unreadable: 0, skippedByField: {}, diffCount: 0 };
test('judge: OK, DIFFER', () => {
  assert.equal(judge(base).verdict, 'OK');
  assert.equal(judge({ ...base, diffCount: 3 }).verdict, 'DIFFER');
});
test('judge: nothing read, site unreadable, or most reads failed is UNMEASURED', () => {
  assert.equal(judge({ ...base, siteReadable: false }).verdict, 'UNMEASURED');
  assert.equal(judge({ ...base, withNo: 0, read: 0 }).verdict, 'UNMEASURED');
  assert.equal(judge({ ...base, read: 0, unreadable: 10 }).verdict, 'UNMEASURED');
  assert.equal(judge({ ...base, read: 4, unreadable: 6 }).verdict, 'UNMEASURED');
  assert.equal(judge({ ...base, read: 5, unreadable: 5 }).verdict, 'OK');
});
test('judge: a night where BSE blanks every field is UNMEASURED, never OK (format change)', () => {
  const all = Object.fromEntries(FIELDS.map((f) => [f, 10]));
  assert.equal(judge({ ...base, skippedByField: all }).verdict, 'UNMEASURED');
  assert.equal(judge({ ...base, skippedByField: { closeDate: 6 } }).verdict, 'UNMEASURED');
  assert.equal(judge({ ...base, skippedByField: { closeDate: 5 } }).verdict, 'OK');
  assert.equal(judge({ ...base, skippedByField: { openDate: 4, lotSize: 4, priceRangeMin: 4 } }).verdict, 'UNMEASURED');
});

test('parseBseBody refuses an HTML refusal page and an empty answer, accepts a real row', () => {
  assert.equal(parseBseBody('<HTML><HEAD><TITLE>Access Denied</TITLE>').ok, false);
  assert.equal(parseBseBody('{"IPONO_0":[]}').ok, false);
  assert.equal(parseBseBody('{"status":"x"}').ok, false);
  assert.equal(parseBseBody(JSON.stringify({ IPONO_0: [INTEGRIS], status: 'ok' })).ok, true);
});

test('istDate adds the fixed IST offset to the UTC instant', () => {
  assert.equal(istDate(Date.parse('2026-12-14T18:29:59Z')), '2026-12-14');
  assert.equal(istDate(Date.parse('2026-12-14T18:30:00Z')), '2026-12-15');
});

test('NAMEDIFF: a site name that differs from BSE ScripName by compact key is reported; suffix and punctuation differences are not', () => {
  assert.equal(nameKey('Integris Medtech Ltd.'), nameKey('INTEGRIS MEDTECH LIMITED'));
  const same = compareBseToSite({ ...siteIntegris, companyName: 'Integris Medtech Limited' }, { ...INTEGRIS, ScripName: 'INTEGRIS MEDTECH LTD' });
  assert.equal(same.nameDiff, null);
  const wrong = compareBseToSite({ ...siteIntegris, companyName: 'Rays of Belief Ltd' }, { ...INTEGRIS, ScripName: 'Rays of Belief O Ltd' });
  assert.deepEqual(wrong.nameDiff, { site: 'Rays of Belief Ltd', bse: 'Rays of Belief O Ltd' });
  assert.equal(compareBseToSite(siteIntegris, INTEGRIS).nameDiff, null, 'a blank site name is not a difference');
});

test('nameKey agrees with the shared compact key on the pairs the link pass binds', () => {
  const same = [
    ['Asset Reconstruction Co.(India) Ltd.', 'ASSET RECONSTRUCTION COMPANY (INDIA) LIMITED'],
    ['IC Electricals Company Ltd', 'IC ELECTRICALS CO LTD'],
    ['Jindal Supreme (India) Ltd.', 'JINDAL SUPREME LTD'],
    ['Foo Industries Ltd. O', 'FOO INDUSTRIES LIMITED'],
    ['Bar Corporation Ltd', 'BAR CORP LTD'],
  ];
  for (const [a, b] of same) assert.equal(nameKey(a), nameKey(b), `${a} vs ${b}`);
  assert.notEqual(nameKey('Rays of Belief Ltd'), nameKey('Rays of Belief O Ltd Twin'));
});

test('noteLines prints Notes, Remarks and Public_Notices of a differing record on one line each', () => {
  const lines = noteLines('utazzo-services', '8177', { Notes: 'Issue\r\n has been   postponed.', Remarks: '  ', Public_Notices: '::error::x' });
  assert.deepEqual(lines, [
    'NOTES utazzo-services ipo_no=8177 Notes="Issue has been postponed."',
    'NOTES utazzo-services ipo_no=8177 Public_Notices="::error::x"',
  ]);
});

test('noteLines says so when the record carries no wording at all', () => {
  assert.deepEqual(noteLines('a', '1', { Notes: '' }), ['NOTES a ipo_no=1 Notes, Remarks and Public_Notices are all blank']);
});

test('noteLines cuts a very long field and says how long it was', () => {
  const [line] = noteLines('a', '1', { Notes: 'x'.repeat(5000) });
  assert.match(line, /Notes="x{4000}" \(cut, 5000 characters\)$/);
});
