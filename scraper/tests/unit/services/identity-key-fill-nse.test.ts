import { describe, expect, it } from 'vitest';
import { nseScripFor, planKeyFill, type KeyRowLite } from '../../../src/services/identity-daily';
import type { NseMasterRow } from '../../../src/scrapers/nse-equity-master';

// Real rows of NSE's SME_EQUITY_L.csv and EQUITY_L.csv, read 23 Dec 2026, and the ISINs Chittorgarh's list prints.
const nse = (symbol: string, name: string, isin: string, board: 'MAIN' | 'SME'): NseMasterRow => ({ symbol, name, isin, board, listingIso: '2025-12-08' });
const NSE_ROWS = [
  nse('CSSL', 'Clear Secured Services Limited', 'INE1EF801010', 'SME'),
  nse('SPEB', 'Speb Adhesives Limited', 'INE1CW901027', 'SME'),
  nse('PINELABS', 'Pine Labs Limited', 'INE15B701018', 'MAIN'),
];
const row = (name: string, extra: Partial<KeyRowLite> = {}) =>
  ({ id: '1', slug: 's', name, status: 'LISTED', isin: null, bseScripCode: null, cin: null, bseIpoNo: null, verifierUrl: null, ...extra }) as KeyRowLite;

describe('identity fill for an issue listed only on NSE (OD-283)', () => {
  it('fills the ISIN, and no BSE code, when NSE lists the same ISIN under the same company', () => {
    const scrip = nseScripFor(NSE_ROWS, 'INE1EF801010');
    expect(planKeyFill(row('Clear Secured Services'), scrip, 'INE1EF801010')).toEqual({ isin: 'INE1EF801010' });
  });
  it('writes nothing without the list page ISIN (a name alone never joins two records, OD-69)', () => {
    expect(nseScripFor(NSE_ROWS, null)).toBeNull();
  });
  it('writes nothing when the NSE ISIN belongs to a different company', () => {
    expect(planKeyFill(row('Invicta Diagnostic'), nseScripFor(NSE_ROWS, 'INE1CW901027'), 'INE1CW901027')).toEqual({});
  });
  it('writes nothing when NSE lists that ISIN twice', () => {
    expect(nseScripFor([...NSE_ROWS, NSE_ROWS[0]], 'INE1EF801010')).toBeNull();
  });
  it('reads past a bracketed alias in the stored name (Pine Labs)', () => {
    const scrip = nseScripFor(NSE_ROWS, 'INE15B701018');
    expect(planKeyFill(row('Pine Labs (Pine Labs One)'), scrip, 'INE15B701018')).toEqual({ isin: 'INE15B701018' });
  });
});
