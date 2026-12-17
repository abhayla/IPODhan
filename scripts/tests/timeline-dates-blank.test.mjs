// E-W9-allotment-reader-detect: c_timeline_dates_blank flags CLOSED/LISTED IPOs whose basis, refund or credit
// date is still blank after the expected day (close + 2 / 4 / 6 days, the schema's own timeline rule).
// Real shape: PR 1910, every current Chittorgarh page returned blank because the reader matched the old layout only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timelineDatesBlankState, summariseTimelineDatesBlank } from '../lib/detection-floor-checks.mjs';

const base = { slug: 'x-ltd', status: 'CLOSED', closeDate: '2026-12-10', basisOfAllotmentDate: '2026-12-14', initiationOfRefundsDate: '2026-12-15', creditOfSharesDate: '2026-12-16' };

test('a complete timeline is ok', () => {
  assert.equal(timelineDatesBlankState(base, '2026-12-20').state, 'ok');
});

test('a blank date is a violation only after close + its offset (2, 4, 6 days)', () => {
  const blank = { ...base, basisOfAllotmentDate: null, initiationOfRefundsDate: null, creditOfSharesDate: null };
  assert.equal(timelineDatesBlankState(blank, '2026-12-12').state, 'ok'); // basis due 12-12, not past
  assert.match(timelineDatesBlankState(blank, '2026-12-13').reason, /basis/);
  const v = timelineDatesBlankState(blank, '2026-12-17');
  assert.equal(v.state, 'violation');
  assert.match(v.reason, /basis.*refund.*credit/);
});

test('no close date means unchecked (no_close_date); an old row outside the window is unchecked (outside_window)', () => {
  assert.deepEqual(timelineDatesBlankState({ ...base, closeDate: null }, '2026-12-20'), { state: 'unchecked', reason: 'no_close_date' });
  assert.deepEqual(timelineDatesBlankState({ ...base, closeDate: '2024-01-01', basisOfAllotmentDate: null }, '2026-12-20'), { state: 'unchecked', reason: 'outside_window' });
});

test('summary lists identities, and examining nothing is UNVERIFIABLE, never PASS', () => {
  const s = summariseTimelineDatesBlank([base, { ...base, slug: 'bad-ltd', creditOfSharesDate: null }, { ...base, slug: 'n', closeDate: null }], '2026-12-20');
  assert.equal(s.status, 'FAIL');
  assert.equal(s.violations.length, 1);
  assert.equal(s.violations[0].row.slug, 'bad-ltd');
  assert.match(s.detail, /examined 2 of 3/);
  assert.equal(summariseTimelineDatesBlank([{ ...base, closeDate: null }], '2026-12-20').status, 'UNVERIFIABLE');
  assert.equal(summariseTimelineDatesBlank([base], '2026-12-20').status, 'PASS');
});
