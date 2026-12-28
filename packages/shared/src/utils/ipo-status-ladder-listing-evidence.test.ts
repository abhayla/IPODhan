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

describe('OD-199 aged listing date', () => {
  const facts = { listingDate: '2026-11-10', listingDateSource: 'CHITTORGARH', listingDateWitnesses: null, listingPrice: null };
  it('is evidence when more than 30 days before today', () => {
    expect(hasListingEvidence({ ...facts, today: '2026-12-11', closeDate: '2026-11-05' })).toBe(true);
  });
  it('is not evidence when the issue closed after that listing date (stale or corrupt)', () => {
    expect(hasListingEvidence({ ...facts, today: '2026-12-14', closeDate: '2026-12-02' })).toBe(false);
    expect(hasListingEvidence({ ...facts, today: '2026-12-14', closeDate: '2026-11-05' })).toBe(true);
  });
  it('is not evidence at exactly 30 days, or without a today', () => {
    expect(hasListingEvidence({ ...facts, today: '2026-12-10', closeDate: '2026-11-05' })).toBe(false);
    expect(hasListingEvidence(facts)).toBe(false);
  });
});

describe('A46 aged listing date guards', () => {
  const facts = { listingDate: '2026-11-10', listingDateSource: 'CHITTORGARH', listingDateWitnesses: null, listingPrice: null, today: '2026-12-14', closeDate: '2026-11-05' };
  it('needs a close date', () => {
    expect(hasListingEvidence({ ...facts, closeDate: null })).toBe(false);
    expect(hasListingEvidence({ ...facts, closeDate: undefined })).toBe(false);
  });
  it('is refused when the open date is after the listing date', () => {
    expect(hasListingEvidence({ ...facts, openDate: '2026-11-20' })).toBe(false);
    expect(hasListingEvidence({ ...facts, openDate: '2026-11-01' })).toBe(true);
  });
  it.each(['WITHDRAWN', 'POSTPONED', 'DELISTED', 'withdrawn'])('is refused for a %s row', (status) => {
    expect(hasListingEvidence({ ...facts, status })).toBe(false);
  });
  it.each(['UPCOMING', 'OPEN', 'CLOSED'])('still counts for a %s row with a close date', (status) => {
    expect(hasListingEvidence({ ...facts, status })).toBe(true);
  });
  it('is unchanged for a price or an exchange date, whatever the close date', () => {
    expect(hasListingEvidence({ ...facts, closeDate: null, listingPrice: 100 })).toBe(true);
    expect(hasListingEvidence({ ...facts, closeDate: null, listingDateSource: 'NSE' })).toBe(true);
    expect(hasListingEvidence({ ...facts, status: 'WITHDRAWN', listingPrice: 100 })).toBe(true);
  });
  it('close equal to listing (archive row with a fallback close) still counts', () => {
    expect(hasListingEvidence({ ...facts, closeDate: '2026-11-10' })).toBe(true);
  });
});

describe('OD-234 exchangeNotListed', () => {
  const facts = { listingDate: '2026-11-10', listingDateSource: 'CHITTORGARH', listingPrice: null, today: '2026-12-16', closeDate: '2026-11-05' };
  const no = (source: string, at: string) => ({ source, value: null, outcome: 'NOT_LISTED', at });
  it('two fresh exchange NOT_LISTED answers outweigh the 30-day rule (the real Twinkle Papers case)', () => {
    expect(hasListingEvidence({ ...facts, listingDateWitnesses: null })).toBe(true);
    expect(hasListingEvidence({ ...facts, listingDateWitnesses: [no('NSE', '2026-12-16T08:00:00Z'), no('BSE', '2026-12-15T08:00:00Z')] })).toBe(false);
  });
  it('one exchange, a stale answer (over 7 days), a future-dated answer or an unreadable list leave the rule as it was', () => {
    expect(hasListingEvidence({ ...facts, listingDateWitnesses: [no('NSE', '2026-12-16T08:00:00Z')] })).toBe(true);
    expect(hasListingEvidence({ ...facts, listingDateWitnesses: [no('NSE', '2026-12-08T08:00:00Z'), no('BSE', '2026-12-16T08:00:00Z')] })).toBe(true);
    expect(hasListingEvidence({ ...facts, listingDateWitnesses: [no('NSE', '2026-12-20T08:00:00Z'), no('BSE', '2026-12-20T08:00:00Z')] })).toBe(true);
    expect(hasListingEvidence({ ...facts, listingDateWitnesses: 'not a list' })).toBe(true);
    expect(hasListingEvidence({ ...facts, today: null, listingDateWitnesses: [no('NSE', '2026-12-16T08:00:00Z'), no('BSE', '2026-12-16T08:00:00Z')] })).toBe(false);
  });
  it('exactly 7 days old still counts, 8 days does not', () => {
    expect(hasListingEvidence({ ...facts, listingDateWitnesses: [no('NSE', '2026-12-09T08:00:00Z'), no('BSE', '2026-12-09T08:00:00Z')] })).toBe(false);
    expect(hasListingEvidence({ ...facts, listingDateWitnesses: [no('NSE', '2026-12-08T08:00:00Z'), no('BSE', '2026-12-08T08:00:00Z')] })).toBe(true);
  });
  it('a listing price or an exchange-stated listing date is still evidence whatever the NOT_LISTED answers say', () => {
    const w = [no('NSE', '2026-12-16T08:00:00Z'), no('BSE', '2026-12-16T08:00:00Z')];
    expect(hasListingEvidence({ ...facts, listingDateWitnesses: w, listingPrice: 212.5 })).toBe(true);
    expect(hasListingEvidence({ ...facts, listingDateWitnesses: w, listingDateSource: 'NSE' })).toBe(true);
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

// W1-05: inside the re-check window (closed within 7 days) a website date never reads as listed.
describe.each([
  ['mainboard', ['NSE', 'BSE']],
  ['NSE SME', ['NSE']],
  ['BSE SME', ['BSE']],
])('listed needs an exchange record, %s', (_segment, exchanges) => {
  const facts = { listingDate: '2026-12-24', listingDateWitnesses: null, listingPrice: null, openDate: '2026-12-17', closeDate: '2026-12-21', status: 'CLOSED', today: '2026-12-28' };
  it('a website listing date alone is not a listing', () => {
    expect(hasListingEvidence({ ...facts, listingDateSource: 'CHITTORGARH' })).toBe(false);
  });
  it.each(exchanges)('a %s date or a listing price is', (exchange) => {
    expect(hasListingEvidence({ ...facts, listingDateSource: exchange })).toBe(true);
    expect(hasListingEvidence({ ...facts, listingDateSource: 'CHITTORGARH', listingPrice: '101.00' })).toBe(true);
  });
});
