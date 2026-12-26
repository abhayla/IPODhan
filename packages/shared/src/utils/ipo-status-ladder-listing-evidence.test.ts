import { describe, it, expect } from 'vitest';
import { hasListingEvidence, listingNotConfirmed } from './ipo-status-ladder';

const base = { listingDate: '2026-12-09', listingDateSource: 'CHITTORGARH', listingDateWitnesses: null, listingPrice: null };

describe('OD-190 hasListingEvidence', () => {
  it('a Chittorgarh or retired-website listing date alone is not evidence', () => {
    expect(hasListingEvidence(base)).toBe(false);
    expect(hasListingEvidence({ ...base, listingDateSource: 'MONEYCONTROL' })).toBe(false);
  });
  it('an exchange-labelled listing date is evidence', () => {
    expect(hasListingEvidence({ ...base, listingDateSource: 'NSE' })).toBe(true);
    expect(hasListingEvidence({ ...base, listingDateSource: 'BSE' })).toBe(true);
  });
  it('an exchange witness of the same date is evidence; of another date or another source is not', () => {
    expect(hasListingEvidence({ ...base, listingDateWitnesses: [{ source: 'BSE', value: '2026-12-09', outcome: 'SUPPLIED' }] })).toBe(true);
    expect(hasListingEvidence({ ...base, listingDateWitnesses: [{ source: 'BSE', value: '2026-12-08' }] })).toBe(false);
    expect(hasListingEvidence({ ...base, listingDateWitnesses: [{ source: 'CHITTORGARH', value: '2026-12-09' }] })).toBe(false);
  });
  it('a stored listing price is evidence even with no date provenance; zero or blank is not', () => {
    expect(hasListingEvidence({ ...base, listingPrice: '212.50' })).toBe(true);
    expect(hasListingEvidence({ ...base, listingPrice: 0 })).toBe(false);
    expect(hasListingEvidence({ ...base, listingPrice: null })).toBe(false);
  });
  it('no listing date and no price: no evidence', () => {
    expect(hasListingEvidence({ ...base, listingDate: null, listingDateSource: 'NSE' })).toBe(false);
  });
});

describe('OD-388 a past listing date is never listing evidence by itself (replaces the OD-199 30-day guess)', () => {
  // The real Twinkle Papers shape on prod, 26 Dec 2026: withdrawn on 30 Jun, a Chittorgarh date months old.
  const twinkle = { status: 'CLOSED', openDate: '2026-06-26', closeDate: '2026-07-03', listingDate: '2026-07-06', listingDateSource: 'CHITTORGARH', listingDateWitnesses: null, listingPrice: null, today: '2026-12-26' };
  it('a months-old website date with no exchange record is not evidence', () => {
    expect(hasListingEvidence(twinkle)).toBe(false);
  });
  it('stays without evidence whatever the exchange lists have or have not answered', () => {
    const no = (source: string) => ({ source, value: null, outcome: 'NOT_LISTED', at: '2026-12-26T08:00:00Z' });
    expect(hasListingEvidence({ ...twinkle, listingDateWitnesses: [no('NSE'), no('BSE')] })).toBe(false);
    expect(hasListingEvidence({ ...twinkle, listingDateWitnesses: 'not a list' })).toBe(false);
  });
  it('an exchange record is what makes it evidence', () => {
    expect(hasListingEvidence({ ...twinkle, listingPrice: 69 })).toBe(true);
    expect(hasListingEvidence({ ...twinkle, listingDateSource: 'BSE' })).toBe(true);
    expect(hasListingEvidence({ ...twinkle, listingDateWitnesses: [{ source: 'NSE', value: null, outcome: 'LISTED_ON_EXCHANGE', at: '2026-12-26T08:00:00Z' }] })).toBe(true);
  });
});

describe('OD-234 part 3 listingNotConfirmed', () => {
  const nl = (source: string) => ({ source, value: null, outcome: 'NOT_LISTED', at: '2026-12-15T10:00:00.000Z' });
  const f = { status: 'LISTED', today: '2026-12-16', closeDate: '2026-11-01', openDate: '2026-10-29', listingDate: '2026-11-06', listingDateSource: 'CHITTORGARH', listingDateWitnesses: [nl('NSE'), nl('BSE')], listingPrice: null };
  it('true only for LISTED with both fresh NOT_LISTED answers and no other evidence', () => {
    expect(listingNotConfirmed(f)).toBe(true);
  });
  it('a listing price, an exchange-stated date or a same-date exchange witness keeps the row confirmed', () => {
    expect(listingNotConfirmed({ ...f, listingPrice: 120 })).toBe(false);
    expect(listingNotConfirmed({ ...f, listingDateSource: 'NSE' })).toBe(false);
    expect(listingNotConfirmed({ ...f, listingDateWitnesses: [nl('NSE'), nl('BSE'), { source: 'BSE', value: '2026-11-06', outcome: 'SUPPLIED' }] })).toBe(false);
  });
  it('one exchange, stale answers or a non-LISTED row are not "not confirmed"', () => {
    expect(listingNotConfirmed({ ...f, listingDateWitnesses: [nl('NSE')] })).toBe(false);
    expect(listingNotConfirmed({ ...f, today: '2026-12-30' })).toBe(false);
    expect(listingNotConfirmed({ ...f, status: 'CLOSED' })).toBe(false);
  });
});

describe('OD-259 the exchange scrip list holding the issue is evidence once the listing date has passed', () => {
  // Real row, prod 22 Dec 2026: Sobo Films Holdings, CLOSED, BSE scrip 545064, only a Chittorgarh listing date.
  const sobo = {
    listingDate: '2026-12-16', listingDateSource: 'CHITTORGARH', listingPrice: null, today: '2026-12-22',
    openDate: '2026-12-09', closeDate: '2026-12-11', status: 'CLOSED',
    listingDateWitnesses: [{ source: 'BSE', value: null, outcome: 'LISTED_ON_EXCHANGE', at: '2026-12-22T18:00:00Z' }],
  };
  it('counts after the listing day', () => {
    expect(hasListingEvidence(sobo)).toBe(true);
  });
  it('does not count on or before the listing day, without a today, or for a terminal row', () => {
    expect(hasListingEvidence({ ...sobo, today: '2026-12-16' })).toBe(false);
    expect(hasListingEvidence({ ...sobo, today: null })).toBe(false);
    expect(hasListingEvidence({ ...sobo, status: 'WITHDRAWN' })).toBe(false);
  });
  it('a non-exchange source with that outcome does not count', () => {
    expect(hasListingEvidence({ ...sobo, listingDateWitnesses: [{ source: 'CHITTORGARH', value: null, outcome: 'LISTED_ON_EXCHANGE' }] })).toBe(false);
  });
});
