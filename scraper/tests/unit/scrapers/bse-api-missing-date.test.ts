import { describe, it, expect } from 'vitest';
import {
  parseBSEDate,
  parseIssuePeriod,
  mapBSEToScrapedIPO,
  type BSEListRow,
  type BSEDetailRow,
} from '../../../src/scrapers/bse-api-scraper.js';
import { buildDescriptionScrapedIPO } from '../../../src/services/description-backfill.js';
import { validateBSEIPOData, validateIPOData } from '../../../src/utils/validators.js';
import { istDateIso } from '../../../src/scheduler/due-step-cycle.js';

const LIST: BSEListRow = {
  Scrip_name: 'SUSAN ELECTRICALS INDIA LIMITED',
  Start_Dt: '2026-06-11T00:00:00',
  End_Dt: '2026-06-15T00:00:00',
  Status: 'L',
  IR_flag: 'IPO',
  IR_FLAG_FULL: 'Book Building',
  IPO_NO: 7770,
  Scrip_cd: 4627,
};
const DETAIL = {
  IPO_NO: '7770',
  ScripName: 'SUSAN ELECTRICALS INDIA LIMITED',
  Issue_Size_No_of_shares: '4019000',
  Price_Band: '120.00-127.00',
  Market_Lot: '1000',
} as BSEDetailRow;

describe('a missing or unreadable BSE date is saved as missing (E-bse-missing-date-today)', () => {
  it.each(['', '   ', 'TBA', '2026-13-45T00:00:00', '2026-02-31T00:00:00'])(
    'Start_Dt/End_Dt %j: no openDate, no closeDate, never today',
    (bad) => {
      const ipo = mapBSEToScrapedIPO({ ...LIST, Start_Dt: bad, End_Dt: bad }, DETAIL);
      expect(ipo.openDate).toBeUndefined();
      expect(ipo.closeDate).toBeUndefined();
      expect(Object.values(ipo)).not.toContain(istDateIso(new Date()));
      expect(ipo).not.toHaveProperty('status');
      expect(ipo.sourceKeys?.[0]?.recordOpenDate).toBeNull();
    },
  );

  it('one missing date leaves the other as BSE printed it', () => {
    const ipo = mapBSEToScrapedIPO({ ...LIST, End_Dt: '' }, DETAIL);
    expect(ipo.openDate).toBe('2026-06-11');
    expect(ipo.closeDate).toBeUndefined();
    expect(ipo).not.toHaveProperty('status');
  });

  it('a stated withdrawal or postponement is still sent without dates', () => {
    const undated = { ...LIST, Start_Dt: '', End_Dt: '' };
    expect(mapBSEToScrapedIPO(undated, { ...DETAIL, Notes: 'The issue has been withdrawn.' }).status).toBe('WITHDRAWN');
    expect(mapBSEToScrapedIPO(undated, { ...DETAIL, Notes: 'The issue has been postponed.' }).status).toBe('POSTPONED');
  });

  it('only the BSE check accepts a record without a status, and keeps the other checks', () => {
    const ipo = mapBSEToScrapedIPO({ ...LIST, Start_Dt: '', End_Dt: '' }, DETAIL);
    expect(validateBSEIPOData(ipo).success).toBe(true);
    expect(validateIPOData(ipo).success).toBe(false); // NSE, Chittorgarh and the rest
    expect(validateBSEIPOData({ ...ipo, openDate: '2026-06-15', closeDate: '2026-06-11' }).success).toBe(false);
  });

  it('valid dates are unchanged', () => {
    const ipo = mapBSEToScrapedIPO(LIST, DETAIL);
    expect([ipo.openDate, ipo.closeDate]).toEqual(['2026-06-11', '2026-06-15']);
    expect(parseBSEDate('2026-06-11')).toBe('2026-06-11');
  });

  it('an impossible day in Issue_Period is not a date', () => {
    expect(parseIssuePeriod('31 Feb 2026 to 03 Mar 2026')).toEqual({ open: null, close: '2026-03-03' });
    expect(parseIssuePeriod('01 June 2026 to 03 June 2026')).toEqual({ open: '2026-06-01', close: '2026-06-03' });
  });

  it('a description backfill of a row with no dates sends no date', () => {
    const ipo = buildDescriptionScrapedIPO(
      { companyName: 'X Ltd', offeringType: 'IPO', status: 'UPCOMING', openDate: null, closeDate: null } as never,
      'A description long enough to be accepted here.',
    );
    expect(ipo.openDate).toBeUndefined();
    expect(ipo.closeDate).toBeUndefined();
  });
});
