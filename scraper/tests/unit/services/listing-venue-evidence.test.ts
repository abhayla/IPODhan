/**
 * Row E-nse-listed-flag-wrong. Real rows and exchange-file readings of 23 Dec 2026 (BSE and NSE files of 22 Dec,
 * NSE EQUITY_L / SME_EQUITY_L). The pre-W-145 aggregator default 'BOTH' left both exchanges on one-exchange IPOs.
 */
import { describe, it, expect } from 'vitest';
import { decideVenues, venuePresence } from '../../../src/services/listing-venue-evidence';
import { indexNseMasterRows, type NseMasterRow } from '../../../src/scrapers/nse-equity-master';
import { indexBseScrips } from '../../../src/scrapers/bse-scrip-master';

const nseRow = (symbol: string, name: string, isin: string, board: NseMasterRow['board']): NseMasterRow => ({ symbol, name, isin, board, listingIso: '' });
const nse = indexNseMasterRows([
  nseRow('ASHUTOSH', 'Ashutosh Fibre Limited', 'INE19FR01012', 'SME'),
  nseRow('MKJEWELS', 'M.K. Sons Fine Jewels Limited', 'INE2IXO01012', 'MAIN'),
]);
const scrip = (scripCode: string, name: string, isin: string) => ({ scripCode, name, isin, group: 'M', status: 'Active' });
const bse = indexBseScrips([
  scrip('544904', 'Fly-Hi Maritime Travels Ltd', 'INE2J7801015'),
  scrip('544905', 'Farm Peace Ltd', 'INE0W2E01010'),
  scrip('544937', 'National Stock Exchange of India Ltd', 'INE721I01024'),
  scrip('545017', 'M K Sons Fine Jewels Ltd', 'INE2IXO01012'),
]);
const row = (companyName: string, segment: string, o: { isin?: string; symbol?: string; bseScripCode?: string } = {}) => ({
  companyName, segment, isin: o.isin ?? null, symbol: o.symbol ?? null, bseScripCode: o.bseScripCode ?? null,
});
const both = ['NSE', 'BSE'];
const decide = (r: ReturnType<typeof row>, stored = both) => decideVenues({ segment: r.segment, stored, ...venuePresence(r, nse, bse) });

describe('decideVenues on the five suspect rows and the class', () => {
  it.each([
    ['Fly-Hi Maritime Travels Ltd', { isin: 'INE2J7801015', bseScripCode: '544904' }],
    ['Farm Peace Ltd', { isin: 'INE0W2E01010', bseScripCode: '544905' }],
  ])('%s (BSE SME) keeps BSE only', (name, ids) => {
    expect(decide(row(name, 'SME', ids))).toEqual({ action: 'SET', value: ['BSE'], reason: 'ONLY_BSE_LISTS_IT' });
  });

  it('Ashutosh Fibre (NSE Emerge, no ISIN stored) keeps NSE only', () => {
    expect(decide(row('Ashutosh Fibre Limited', 'SME', { symbol: 'ASHUTOSH' }))).toEqual({ action: 'SET', value: ['NSE'], reason: 'ONLY_NSE_LISTS_IT' });
  });

  it('Twinkle Papers: on neither exchange, so no exchange is shown', () => {
    expect(decide(row('Twinkle Papers', 'SME', { symbol: 'TWINKLE' }))).toEqual({ action: 'SET', value: [], reason: 'FOUND_ON_NEITHER_LIST' });
  });

  it('National Stock Exchange of India (mainboard) is not listed on NSE', () => {
    expect(decide(row('National Stock Exchange of India Limited', 'MAINBOARD', { isin: 'INE721I01024', symbol: 'NSE', bseScripCode: '544937' })))
      .toEqual({ action: 'SET', value: ['BSE'], reason: 'ONLY_BSE_LISTS_IT' });
  });

  it('M.K. Sons (stored symbol MKSONS, NSE symbol MKJEWELS) really is on both', () => {
    expect(decide(row('M.K. Sons Fine Jewels Ltd', 'MAINBOARD', { isin: 'INE2IXO01012', symbol: 'MKSONS', bseScripCode: '545017' }))).toMatchObject({ action: 'KEEP' });
  });

  it('a mainboard row with no ISIN that no file names is left alone (absence is not proven)', () => {
    expect(decide(row('Canara HSBC Life Insurance', 'MAINBOARD'))).toEqual({ action: 'KEEP', reason: 'UNPROVEN' });
  });

  it('a mainboard row is never narrowed to NSE on BSE absence alone', () => {
    expect(decideVenues({ segment: 'MAINBOARD', stored: both, onNse: true, onBse: false })).toEqual({ action: 'KEEP', reason: 'UNPROVEN' });
  });

  it('a set an offer document or the admin holds is not touched (OD-129)', () => {
    for (const storedSource of ['DRHP', 'ADMIN']) {
      expect(decideVenues({ segment: 'SME', stored: both, onNse: false, onBse: true, storedSource })).toEqual({ action: 'KEEP', reason: 'DOCUMENT_HELD' });
    }
  });

  it('a BSE name shared by two scrips counts as present, never as absent', () => {
    const twins = indexBseScrips([scrip('1', 'Farm Peace Ltd', 'INE000000001'), scrip('2', 'Farm Peace Ltd', 'INE000000002')]);
    expect(venuePresence(row('Farm Peace Ltd', 'SME'), nse, twins).onBse).toBe(true);
  });

  it('a single-exchange row is not judged', () => {
    expect(decideVenues({ segment: 'SME', stored: ['NSE'], onNse: false, onBse: false })).toEqual({ action: 'KEEP', reason: 'ONE_EXCHANGE' });
  });
});
