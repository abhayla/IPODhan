import { describe, it, expect } from 'vitest';
import { buildInShort, type InShortInput } from '@/lib/ipo-detail/in-short';

const base: InShortInput = {
  companyName: 'Harit Industries Ltd', segment: 'SME', issueSize: 700000000, issueType: 'BOOK_BUILDING',
  freshIssue: 700000000, ofsIssue: null, priceRangeMin: 114, priceRangeMax: 120, lotSize: 1200,
  openDate: '2026-12-17', closeDate: '2026-12-21', allotmentDate: '2026-12-22', listingDate: '2026-12-24',
  registrar: 'Bigshare Services', status: 'OPEN',
};

describe('buildInShort', () => {
  it('writes the basic facts', () => {
    const s = buildInShort(base);
    expect(s).toContain('SME book-built issue');
    expect(s).toContain('all fresh shares');
    expect(s).toContain('1,200 shares');
    expect(s).toContain('Bigshare Services is the registrar');
  });
  it('says To be announced for an undeclared price band, lot and dates', () => {
    const s = buildInShort({ ...base, priceRangeMin: null, priceRangeMax: null, lotSize: null, openDate: null, closeDate: null, allotmentDate: null, listingDate: null, registrar: null });
    expect(s).toContain('Price band: To be announced');
    expect(s).toContain('Lot size: To be announced');
    expect(s).toContain('Bidding dates: To be announced');
    expect(s).not.toContain('registrar');
  });
  it('never invents an issue size', () => {
    expect(buildInShort({ ...base, issueSize: null })).toContain('with the size to be announced');
  });
  it('uses past tense once listed', () => {
    const s = buildInShort({ ...base, status: 'LISTED' });
    expect(s).toContain('Bidding ran');
    expect(s).toContain('Allotment was on');
    expect(s).toContain('it listed on');
    expect(s).not.toContain('is expected');
  });
  it('says nothing about a schedule for a withdrawn offer', () => {
    const s = buildInShort({ ...base, status: 'WITHDRAWN' });
    expect(s).not.toContain('Bidding');
    expect(s).not.toContain('Allotment');
  });
});
