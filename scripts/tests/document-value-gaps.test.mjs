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
