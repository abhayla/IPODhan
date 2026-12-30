// Requirement 3.2 (row E-symbol-match-renames-ipo): the fallback write door refuses an exchange record that
// is not proven to be this IPO when it would change the company name or CIN. The consolidation door and the
// identity hold run against a real database in tests/integration/live-name-rename.integration.test.ts.
import { describe, expect, it } from 'vitest';
import { sameIpoBySymbol } from '@ipodhan/shared/repositories';
import { fallbackDoorMayReplaceStoredValue } from '../../../src/services/data-consolidation-service';
import { refusesLiveIdentityChange } from '../../../src/services/live-same-ipo-rules';

const door = (over: Partial<Parameters<typeof fallbackDoorMayReplaceStoredValue>[0]>) =>
  fallbackDoorMayReplaceStoredValue({
    fieldName: 'companyName', holderSource: null, incomingSource: 'NSE', ipoId: 'ipo-1', segment: 'SME',
    listingExchanges: ['NSE'], ipoStatus: 'OPEN', storedValue: 'Oswal Cables Limited', incomingValue: 'Sona Metals Limited',
    storedName: 'Oswal Cables Limited', incomingName: 'Sona Metals Limited', ...over,
  });

describe('fallback door: who the page is about', () => {
  it.each(['UPCOMING', 'OPEN', 'CLOSED', 'LISTED'])('keeps the name of a %s IPO against another company', (ipoStatus) => {
    expect(door({ ipoStatus })).toEqual({ allowed: false, reason: 'HELD_UNPROVEN_SAME_IPO' });
  });

  it('keeps the CIN when the record names another company', () => {
    expect(door({ fieldName: 'cin', storedValue: 'L31300MH2010PLC000001', incomingValue: 'L27100DL2011PLC000002' }))
      .toEqual({ allowed: false, reason: 'HELD_UNPROVEN_SAME_IPO' });
  });

  it('does not hold Ltd written for Limited', () => {
    expect(door({ incomingValue: 'Oswal Cables Ltd', incomingName: 'Oswal Cables Ltd' }).reason).not.toBe('HELD_UNPROVEN_SAME_IPO');
  });

  it('never re-types an IPO as an FPO', () => {
    expect(door({ fieldName: 'offeringType', storedValue: 'IPO', incomingValue: 'FPO' }).reason).toBe('HELD_UNPROVEN_SAME_IPO');
  });

  it('accepts a rename when the CIN proves the same company', () => {
    const record = { symbol: 'KWAL', companyName: 'Sona Metals Limited', cin: 'L31300MH2010PLC000001', sourceKeys: [{ source: 'NSE' }] };
    const row = { symbol: 'KWAL', companyName: 'Oswal Cables Limited', cin: 'U31300MH2010PTC000001', offeringType: 'IPO' };
    expect(sameIpoBySymbol(record, row)).toBe(true);
    expect(refusesLiveIdentityChange({
      field: 'companyName', incoming: 'NSE', proven: sameIpoBySymbol(record, row), storedValue: row.companyName,
      incomingValue: record.companyName, storedName: row.companyName, incomingName: record.companyName,
    })).toBe(false);
  });

  it('leaves a document free to change the name', () => {
    expect(door({ incomingSource: 'DRHP' }).reason).not.toBe('HELD_UNPROVEN_SAME_IPO');
  });
});
