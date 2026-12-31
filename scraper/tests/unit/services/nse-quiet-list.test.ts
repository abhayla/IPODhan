/** Row E-nse-empty-list-alarm: when must NSE's issue list have rows? */
import { describe, it, expect } from 'vitest';
import { issuesExpectedOnNseList, type NseIssueRecord } from '../../../src/services/nse-quiet-list.js';

const at = (ist: string) => new Date(`${ist}+05:30`);
const row = (over: Partial<NseIssueRecord> = {}): NseIssueRecord => ({
  companyName: 'X', offeringType: 'IPO', status: 'OPEN', listingExchanges: ['NSE'],
  openDate: '2026-12-28', closeDate: '2026-12-30', nseGaveOpenDate: false, ...over,
});
const expected = (r: NseIssueRecord, ist: string) => issuesExpectedOnNseList([r], at(ist)).length === 1;

describe('issuesExpectedOnNseList', () => {
  it('open window, close day included until midnight IST', () => {
    expect(expected(row(), '2026-12-29T03:00:00')).toBe(true);
    expect(expected(row({ status: 'CLOSED' }), '2026-12-30T23:30:00')).toBe(true);
    expect(expected(row({ status: 'CLOSED' }), '2026-12-31T00:00:00')).toBe(false);
  });

  it('on the open day only from the 10:00 bidding start, unless NSE already announced it', () => {
    expect(expected(row(), '2026-12-28T09:59:00')).toBe(false);
    expect(expected(row(), '2026-12-28T10:00:00')).toBe(true);
    expect(expected(row({ nseGaveOpenDate: true }), '2026-12-28T00:30:00')).toBe(true);
  });

  it('upcoming only when NSE itself gave the open date (SME has no NSE upcoming list)', () => {
    const next = row({ status: 'UPCOMING', openDate: '2027-01-07', closeDate: '2027-01-11' });
    expect(expected(next, '2026-12-31T09:00:00')).toBe(false);
    expect(expected({ ...next, nseGaveOpenDate: true }, '2026-12-31T09:00:00')).toBe(true);
  });

  it('a missing close date counts on the open day onward only while the status says open', () => {
    expect(expected(row({ closeDate: null }), '2026-12-29T12:00:00')).toBe(true);
    expect(expected(row({ closeDate: null, status: 'CLOSED' }), '2026-12-29T12:00:00')).toBe(false);
  });

  it('ignores withdrawn, postponed, BSE-only, rights and undated rows', () => {
    const now = '2026-12-29T12:00:00';
    expect(expected(row({ status: 'WITHDRAWN' }), now)).toBe(false);
    expect(expected(row({ status: 'POSTPONED' }), now)).toBe(false);
    expect(expected(row({ listingExchanges: ['BSE'] }), now)).toBe(false);
    expect(expected(row({ listingExchanges: null, nseGaveOpenDate: true }), now)).toBe(true);
    expect(expected(row({ offeringType: 'RIGHTS' }), now)).toBe(false);
    expect(expected(row({ offeringType: 'FPO' }), now)).toBe(true);
    expect(expected(row({ openDate: null, closeDate: null }), now)).toBe(false);
  });
});
