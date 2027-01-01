import { describe, it, expect } from 'vitest';
import { buildInShort, type InShortInput } from '@/lib/ipo-detail/in-short';
import { blankLabels } from '@/lib/ipo-detail/blank-label';

const base: InShortInput = {
  companyName: 'Harit Industries Ltd', segment: 'SME', issueSize: 700000000, issueType: 'BOOK_BUILDING',
  freshIssue: 700000000, ofsIssue: null, priceRangeMin: 114, priceRangeMax: 120, lotSize: 1200,
  openDate: '2026-12-17', closeDate: '2026-12-21', allotmentDate: '2026-12-22', listingDate: '2026-12-24',
  registrar: 'Bigshare Services', status: 'OPEN', hasOfferDocument: true,
};

describe('buildInShort', () => {
  it('writes the basic facts', () => {
    const s = buildInShort(base);
    expect(s).toContain('SME book-built issue');
    expect(s).toContain('all fresh shares');
    expect(s).toContain('1,200 shares');
    expect(s).toContain('Bigshare Services is the registrar');
  });
  it('says why the price band, lot and dates are blank', () => {
    const s = buildInShort({ ...base, status: 'UPCOMING', priceRangeMin: null, priceRangeMax: null, lotSize: null, openDate: null, closeDate: null, allotmentDate: null, listingDate: null, registrar: null, blank: blankLabels({ 'ipos.priceRangeMax': 'NOT_ANNOUNCED_YET', 'ipos.lotSize': 'NOT_ANNOUNCED_YET', 'ipos.openDate': 'NOT_ANNOUNCED_YET' }) });
    expect(s).toContain('Price band: Not announced yet');
    expect(s).toContain('Lot size: Not announced yet');
    expect(s).toContain('Bidding dates: Not announced yet');
    expect(s).not.toContain('registrar');
  });
  it('never invents an issue size', () => {
    expect(buildInShort({ ...base, status: 'UPCOMING', issueSize: null })).toContain('with the size not confirmed yet');
  });
  it('uses past tense once listed', () => {
    const s = buildInShort({ ...base, status: 'LISTED' });
    expect(s).toContain('Bidding ran');
    expect(s).toContain('Allotment was on');
    expect(s).toContain('it listed on');
    expect(s).not.toContain('is expected');
  });
  it('gives no schedule and no invitation to apply for a postponed offer', () => {
    const s = buildInShort({ ...base, status: 'POSTPONED' });
    expect(s).toContain('has been postponed');
    expect(s).not.toContain('Bidding');
    expect(s).not.toContain('Allotment');
    expect(s).not.toMatch(/appl(y|ies)/i);
  });
  it('says nothing about a schedule for a withdrawn offer', () => {
    const s = buildInShort({ ...base, status: 'WITHDRAWN' });
    expect(s).not.toContain('Bidding');
    expect(s).not.toContain('Allotment');
  });
});

describe('buildInShort tense follows the IST day, not stored status alone', () => {
  const closedPast = { ...base, status: 'CLOSED', openDate: '2026-12-15', closeDate: '2026-12-17', allotmentDate: '2026-12-18', listingDate: '2026-12-22' };
  it('past allotment date on a CLOSED IPO is a bare label', () => {
    const s = buildInShort({ ...closedPast, todayIst: '2026-12-19' });
    expect(s).toContain('Allotment date: 18 Dec');
    expect(s).not.toContain('is expected');
    expect(s).toContain('listing on');
  });
  it('allotment today or later is still expected', () => {
    expect(buildInShort({ ...closedPast, todayIst: '2026-12-18' })).toContain('Allotment is expected on');
    expect(buildInShort({ ...closedPast, todayIst: '2026-12-17' })).toContain('Allotment is expected on');
  });
  it('past listing date on an unlisted IPO is a bare label', () => {
    expect(buildInShort({ ...closedPast, todayIst: '2026-12-23' })).toContain('listing date: 22 Dec');
  });
  it('OPEN IPO whose close date has passed does not say "runs"', () => {
    const s = buildInShort({ ...base, status: 'OPEN', closeDate: '2026-12-21', todayIst: '2026-12-22' });
    expect(s).toContain('Bidding dates:');
    expect(s).not.toContain('Bidding runs');
  });
  it('OPEN IPO closing today still runs', () => {
    expect(buildInShort({ ...base, status: 'OPEN', closeDate: '2026-12-21', todayIst: '2026-12-21' })).toContain('Bidding runs');
  });

  it('adds the minimum application, the parties and the offer-document line for a live issue', () => {
    const s = buildInShort({ ...base, minRetailLots: 2, leadManager: 'Indorient Financial Services' });
    expect(s).toContain('apply for at least 2 lots');
    expect(s).toContain('Indorient Financial Services is the lead manager and Bigshare Services is the registrar.');
    expect(s).toContain('Read the offer document before you apply.');
  });
  it('drops each sentence when its field is missing and the issue is done', () => {
    const s = buildInShort({ ...base, status: 'LISTED', minRetailLots: 2 });
    expect(s).not.toContain('at least');
    expect(s).not.toContain('Read the offer document');
  });
  it('says "Issue price" with one price for a fixed-price issue, never "Price band"', () => {
    const s = buildInShort({ ...base, issueType: 'FIXED_PRICE', priceRangeMin: 76, priceRangeMax: 85 });
    expect(s).toContain('Issue price: ₹85');
    expect(s).not.toContain('Price band');
  });
  it.each(['UPCOMING', 'OPEN'])('%s with no offer document on the page: says the link is awaited', (status) => {
    const s = buildInShort({ ...base, status, hasOfferDocument: false });
    expect(s).not.toContain('Read the offer document');
    expect(s).toContain('The official offer document link is awaited.');
  });
  it('keeps the read sentence when the page shows the document', () => {
    const s = buildInShort(base);
    expect(s).toContain('Read the offer document before you apply.');
    expect(s).not.toContain('awaited');
  });
});
