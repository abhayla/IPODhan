import { describe, it, expect } from 'vitest';
import { planStoredSmeNii, type StoredSmeNii } from '../../../src/services/subscription-reading-rules.js';

// Neptune Holidays (BSE SME, closed 23 Dec 2026), rows as served by ipodhan.com on 28 Dec.
const NEPTUNE: StoredSmeNii = {
  timestamp: '2026-12-23T13:28:43.000Z', sharesOffered: 4608000, qibSharesOffered: 44800, niiSharesOffered: 1427200,
  niiSharesBid: 4246400, retailSharesOffered: 3136000, employeeSharesOffered: null,
  niiSubscription: '2.98', bNIISubscription: null, sNIISubscription: null,
};
const NO_COUNTS: StoredSmeNii = {
  timestamp: '2026-12-22T13:29:12.000Z', sharesOffered: null, qibSharesOffered: null, niiSharesOffered: null,
  niiSharesBid: null, retailSharesOffered: null, employeeSharesOffered: null,
  niiSubscription: '11.85', bNIISubscription: null, sNIISubscription: null,
};
const context = { marketMakerShares: 368000, closeDate: '2026-12-23' };

describe('planStoredSmeNii', () => {
  it('takes the market maker out of a stored NII (2.98 -> 3.66 on 10,59,200)', () => {
    expect(planStoredSmeNii(NEPTUNE, context)).toMatchObject({
      verdict: 'RECALCULATED',
      set: { niiSubscription: 3.66, niiSharesOffered: 1059200, niiSharesBid: 3878400, bNIISubscription: null, sNIISubscription: null },
    });
  });
  it('changes nothing on a row already without it, so a second run is a no-op', () => {
    const repaired = { ...NEPTUNE, niiSharesOffered: 1059200, niiSharesBid: 3878400, niiSubscription: '3.66' };
    expect(planStoredSmeNii(repaired, context)).toEqual({ verdict: 'OK' });
    expect(planStoredSmeNii(repaired, { ...context, marketMakerShares: null })).toEqual({ verdict: 'OK' });
  });
  it('blanks NII that has no share counts behind it (Apar 11.85)', () => {
    expect(planStoredSmeNii(NO_COUNTS, { marketMakerShares: null, closeDate: '2026-12-22' })).toMatchObject({
      verdict: 'BLANKED', set: { niiSubscription: null, niiSharesOffered: null, niiSharesBid: null },
    });
  });
  it('blanks NII on a reading taken before the close: the market maker may or may not have bid', () => {
    expect(planStoredSmeNii({ ...NEPTUNE, timestamp: '2026-12-23T09:00:00.000Z' }, context)).toMatchObject({
      verdict: 'BLANKED', set: { niiSubscription: null, niiSharesOffered: 1059200, niiSharesBid: null },
    });
  });
  it('blanks NII and its shares offered when the reserved count is unknown', () => {
    expect(planStoredSmeNii(NEPTUNE, { ...context, marketMakerShares: null })).toMatchObject({
      verdict: 'BLANKED', set: { niiSubscription: null, niiSharesOffered: null },
    });
  });
  it('writes nothing when the category shares do not add up either way', () => {
    expect(planStoredSmeNii({ ...NEPTUNE, sharesOffered: 4700000 }, context)).toMatchObject({ verdict: 'UNRESOLVED' });
  });
  it('leaves a row with no NII at all', () => {
    expect(planStoredSmeNii({ ...NO_COUNTS, niiSubscription: null }, context)).toEqual({ verdict: 'OK' });
  });
});
