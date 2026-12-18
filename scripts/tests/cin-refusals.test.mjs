// Nightly check `d_cin_refusals` (E1680b). Builtins only: the pure line and the SQL shape.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CIN_REFUSALS_SQL, CIN_REFUSAL_PREFIX, describeCinRefusal } from '../lib/cin-refusals.mjs';

test('(d_cin_refusals) a refusal line names the IPO, stored CIN, type, source, printed CIN and url', () => {
  const line = describeCinRefusal({
    slug: 'adisoft-technologies-ltd', companyName: 'Adisoft Technologies Limited', storedCin: 'U74900MH2011PLC221087',
    docType: 'PROSPECTUS', source: 'BSE',
    outcome: "identity_cin_mismatch (cover CIN U31108PN2013PLC146157 is not the IPO's U74900MH2011PLC221087)",
    url: 'https://listing.bseindia.com/Download/x.pdf', lastAttemptAt: '2026-12-18T06:00:00.000Z',
  });
  for (const part of ['adisoft-technologies-ltd', 'U74900MH2011PLC221087', 'U31108PN2013PLC146157', 'PROSPECTUS', 'BSE', 'x.pdf', '2026-12-18']) {
    assert.ok(line.includes(part), `${part} missing from: ${line}`);
  }
});

test('(d_cin_refusals) the SQL reads the identity outcome from last_attempt and tolerates a non-array value', () => {
  assert.equal(CIN_REFUSAL_PREFIX, 'identity_cin_mismatch');
  assert.match(CIN_REFUSALS_SQL, /a->>'outcome' LIKE 'identity_cin_mismatch \(%'/);
  assert.match(CIN_REFUSALS_SQL, /jsonb_typeof\(s\.last_attempt\) = 'array'/);
  assert.match(CIN_REFUSALS_SQL, /i\.cin/);
});
