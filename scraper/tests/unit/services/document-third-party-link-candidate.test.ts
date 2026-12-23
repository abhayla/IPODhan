/**
 * E-offer-doc-official-copy: the 12 LISTED SME IPOs whose only documents row is a third-party-site link
 * (production, 23 Dec 2026) must be asked for their official copy. A BSE-only row has no exchange record
 * to ask until it holds its BSE IPO number: its symbol is not an NSE key.
 */
import { describe, it, expect } from 'vitest';
import { isDiscoveryCandidate } from '../../../src/services/document-state-machine';
import { isThirdPartySiteUrl } from '@ipodhan/shared/utils/third-party-hosts';

const now = new Date('2026-12-23T00:00:00Z');
const base = { status: 'LISTED', neverSettled: true, now };

describe('backlog candidate key (E-offer-doc-official-copy)', () => {
  it('waits for the BSE IPO number on a BSE-only row (anubhav-plast)', () => {
    const row = { ...base, listingDate: '2026-06-29', symbol: 'ANUBHAV', listingExchanges: ['BSE'] };
    expect(isDiscoveryCandidate({ ...row, bseIpoNo: null })).toBe(false);
    expect(isDiscoveryCandidate({ ...row, bseIpoNo: 7780 })).toBe(true);
  });

  it('takes the symbol as the key on an NSE row (q-line-biotech) and when the exchange is unknown', () => {
    const row = { ...base, listingDate: '2026-05-29', symbol: 'QLINE', bseIpoNo: null };
    expect(isDiscoveryCandidate({ ...row, listingExchanges: ['NSE'] })).toBe(true);
    expect(isDiscoveryCandidate({ ...row, listingExchanges: null })).toBe(true);
    expect(isDiscoveryCandidate({ ...row, listingExchanges: [] })).toBe(true);
  });

  it('keeps an in-window BSE-only row a candidate with no number', () => {
    expect(
      isDiscoveryCandidate({ ...base, listingDate: '2026-12-20', symbol: 'X', bseIpoNo: null, listingExchanges: ['BSE'] }),
    ).toBe(true);
  });
});

describe('third-party document hosts', () => {
  it('names the stored third-party links and no official host', () => {
    expect(isThirdPartySiteUrl('https://www.chittorgarh.net/reports/ipo_notes/q-line-biotech-ltd-prospectus.pdf')).toBe(true);
    for (const official of [
      'https://nsearchives.nseindia.com/emerge/corporates/content/KRMAyurvedaLimited_PROSP.pdf',
      'https://listing.bseindia.com/Download/8888888/PreAnchor/RHP_20260928180139.zip',
      'https://www.sebi.gov.in/sebi_data/attachdocs/x.pdf',
      'https://shayonaengg.com/engineering/wp-content/uploads/2026/01/6.Shayona_Prospectus_Final.pdf',
      'https://example.com/?ref=chittorgarh.com',
    ]) {
      expect(isThirdPartySiteUrl(official), official).toBe(false);
    }
  });
});
