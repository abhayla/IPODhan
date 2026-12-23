// PR 1b: the nightly list names every live IPO with a value refused, missed or unread in its documents.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyGaps, formatGaps } from '../lib/document-value-gaps.mjs';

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
