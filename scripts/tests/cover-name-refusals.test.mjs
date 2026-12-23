// Nightly check `d_cover_name_refusals` (OD-196). Builtins only: the pure line and the SQL shape.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COVER_REFUSALS_SQL, COVER_REFUSAL_OUTCOMES, describeCoverRefusal } from '../lib/cover-name-refusals.mjs';

test('(d_cover_name_refusals) a refusal line names the IPO, the stored name, the type, the source and the url', () => {
  const line = describeCoverRefusal({
    slug: 'veritas-finance-ltd', companyName: 'Veritas Finance Ltd.', docType: 'BASIS_OF_ALLOTMENT_AD', source: 'NSE',
    url: 'https://nsearchives.nseindia.com/content/x.pdf', lastAttemptAt: '2026-12-13T14:52:02.871Z',
  });
  for (const part of ['veritas-finance-ltd', 'Veritas Finance Ltd.', 'BASIS_OF_ALLOTMENT_AD', 'NSE', 'nsearchives', '2026-12-13']) {
    assert.ok(line.includes(part), `${part} missing from: ${line}`);
  }
});

test('(d_cover_name_refusals) the SQL reads the verifier outcome from last_attempt and tolerates a non-array value', () => {
  assert.deepEqual(COVER_REFUSAL_OUTCOMES, ['rejected:wrong_company', 'rejected:unproven_company', 'rejected:unreadable_cover']);
  assert.match(COVER_REFUSALS_SQL, /a->>'outcome' IN \('rejected:wrong_company', 'rejected:unproven_company', 'rejected:unreadable_cover'\)/);
  assert.match(COVER_REFUSALS_SQL, /jsonb_typeof\(s\.last_attempt\) = 'array'/);
  assert.match(COVER_REFUSALS_SQL, /i\.company_name/);
});
