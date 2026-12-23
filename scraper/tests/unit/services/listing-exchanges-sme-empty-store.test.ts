/** Row E-nse-listed-flag-wrong: the fallback door wrote both exchanges onto an SME row that had none stored. */
import { describe, it, expect } from 'vitest';
import { mergeListingExchangesForSource } from '../../../src/services/data-persister';

describe('mergeListingExchangesForSource: an SME issue never takes two exchanges', () => {
  it("Farm Peace (SME), nothing stored, a page saying 'BOTH' writes no exchange", () => {
    expect(mergeListingExchangesForSource([], 'CHITTORGARH', 'BOTH', 'SME')).toEqual([]);
    expect(mergeListingExchangesForSource(null, 'CHITTORGARH', 'BOTH', 'SME')).toEqual([]);
  });

  it('a document claiming both boards does not widen an SME row either', () => {
    expect(mergeListingExchangesForSource(['BSE'], 'DRHP', 'BOTH', 'SME')).toEqual(['BSE']);
  });

  it('a mainboard issue still takes both, and an SME issue still takes its one', () => {
    expect(mergeListingExchangesForSource([], 'CHITTORGARH', 'BOTH', 'MAINBOARD')).toEqual(['NSE', 'BSE']);
    expect(mergeListingExchangesForSource([], 'CHITTORGARH', 'BSE', 'SME')).toEqual(['BSE']);
  });
});
