/**
 * E3c: the NSE board sends series "EQUITY" for mainboard issues (stored keys read SYMBOL|EQUITY),
 * so segment detection that only knew "EQ" left segment null.
 */
import { describe, it, expect } from 'vitest';
import { transformIPOData } from '../../../src/scrapers/nse-api-client.js';

const base = {
  companyName: 'Atomberg Technologies Limited', symbol: 'ATOMBERG', issuePrice: '120 to 127',
  issueStartDate: '09-Dec-2026', issueEndDate: '11-Dec-2026', status: 'Active',
};

describe('transformIPOData segment from NSE series', () => {
  it.each([
    ['EQUITY', 'MAINBOARD'], ['EQ', 'MAINBOARD'], ['SME', 'SME'],
  ])('series %s -> segment %s', (series, segment) => {
    expect(transformIPOData({ ...base, series }, 'ipo').segment).toBe(segment);
  });

  it('an unknown series with no platform text stays null', () => {
    expect(transformIPOData({ ...base, series: 'DEBT' }, 'ipo').segment).toBeNull();
  });
});
