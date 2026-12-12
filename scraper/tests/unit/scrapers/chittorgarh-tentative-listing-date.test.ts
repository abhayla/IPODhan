import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { chittorgarhListingDate, scrapeChittorgarhIPOs } from '../../../src/scrapers/chittorgarh-scraper.js';

/**
 * OD-177. Cells captured from the live report 82 on 2026-12-13 (read-only):
 *   Integris Medtech  'Listing Date' = '11-Dec-2026'        ~ListingDate 2026-12-11  (stated)
 *   Veritas Finance   'Listing Date' = '16-Dec-2026<span…>T</span>'  ~ListingDate 2026-12-16  (tentative, badge)
 *   Anjali Labtech    'Listing Date' = ''                   ~ListingDate 2026-12-28  (tentative, blank)
 */
const BADGE =
  '16-Dec-2026<span class="badge rounded-pill bg-warning ms-2" data-component="keyword-popup" style="cursor: pointer;" data-record-id="1386">T</span>';
const at = (iso: string) => new Date(iso);

describe('chittorgarhListingDate', () => {
  it('a plain date cell is stated', () => {
    expect(chittorgarhListingDate('11-Dec-2026', '2026-12-11T00:00:00.000Z', at('2026-12-13T06:00:00Z')))
      .toEqual({ date: '2026-12-11', stated: true });
  });

  it('a date with the T badge is tentative: kept while ahead, never stated', () => {
    expect(chittorgarhListingDate(BADGE, '2026-12-16T00:00:00.000Z', at('2026-12-13T06:00:00Z')))
      .toEqual({ date: '2026-12-16', stated: false });
  });

  it('a blank cell with a metadata date is tentative: kept while ahead, never stated', () => {
    expect(chittorgarhListingDate('', '2026-12-28T00:00:00.000Z', at('2026-12-13T06:00:00Z')))
      .toEqual({ date: '2026-12-28', stated: false });
  });

  it('a tentative date is kept on its own day (IST)', () => {
    // 15 Dec 2026 19:00 UTC is already 16 Dec 00:30 IST.
    expect(chittorgarhListingDate(BADGE, '2026-12-16T00:00:00.000Z', at('2026-12-15T19:00:00Z')).date).toBe('2026-12-16');
  });

  it('a tentative date that has passed without being stated is dropped', () => {
    expect(chittorgarhListingDate(BADGE, '2026-12-16T00:00:00.000Z', at('2026-12-17T06:00:00Z')))
      .toEqual({ date: undefined, stated: false });
    expect(chittorgarhListingDate('', '2026-12-28T00:00:00.000Z', at('2027-01-05T06:00:00Z')))
      .toEqual({ date: undefined, stated: false });
  });

  it('no date anywhere is no date', () => {
    expect(chittorgarhListingDate('', undefined)).toEqual({ date: undefined, stated: false });
    expect(chittorgarhListingDate(undefined, undefined)).toEqual({ date: undefined, stated: false });
  });

  it('a stated cell with no metadata date is parsed from the cell', () => {
    expect(chittorgarhListingDate('11-Dec-2026', undefined, at('2026-12-13T06:00:00Z')))
      .toEqual({ date: '2026-12-11', stated: true });
  });
});

describe('scrapeChittorgarhIPOs with a tentative listing date (OD-177)', () => {
  const base = {
    'Opening Date': '09-Dec-2026',
    'Closing Date': '11-Dec-2026',
    'Issue Price (Rs.)': '100.00',
    'Pricing Method': 'Bookbuilding',
    'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '500.00',
    'Listing at': 'BSE, NSE',
    'Lead Manager': '',
    '~Issue_Open_Date': '2026-12-09T00:00:00.000Z',
    '~IssueCloseDate': '2026-12-11T00:00:00.000Z',
    '~ListingDate': '2026-12-16T00:00:00.000Z',
  };
  const rows = [
    { ...base, Company: '<a href="/ipo/stated-co-ipo/9001/">Stated Co IPO</a>', '~URLRewrite_Folder_Name': 'stated-co-ipo', 'Listing Date': '16-Dec-2026' },
    { ...base, Company: '<a href="/ipo/postponed-co-ipo/9002/">Postponed Co IPO</a>', '~URLRewrite_Folder_Name': 'postponed-co-ipo', 'Listing Date': BADGE },
  ];
  const realFetch = global.fetch;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ msg: 1, reportTableData: rows }) })) as never;
  });
  afterEach(() => {
    vi.useRealTimers();
    global.fetch = realFetch;
  });

  it('after the date has passed, only the stated row is LISTED; the tentative one is CLOSED with no listing date', async () => {
    vi.setSystemTime(new Date('2026-12-18T06:00:00Z'));
    const { ipos } = await scrapeChittorgarhIPOs();
    const by = Object.fromEntries(ipos.map(i => [i.companyName, i]));
    const stated = Object.values(by).find(i => /Stated/.test(i.companyName))!;
    const postponed = Object.values(by).find(i => /Postponed/.test(i.companyName))!;
    expect(stated.status).toBe('LISTED');
    expect(stated.listingDate).toBe('2026-12-16');
    expect(postponed.status).toBe('CLOSED');
    expect(postponed.listingDate).toBeUndefined();
  });

  it('before the date, the tentative date is still carried and nothing is LISTED', async () => {
    vi.setSystemTime(new Date('2026-12-13T06:00:00Z'));
    const { ipos } = await scrapeChittorgarhIPOs();
    expect(ipos.map(i => i.status)).toEqual(['CLOSED', 'CLOSED']);
    expect(ipos.map(i => i.listingDate)).toEqual(['2026-12-16', '2026-12-16']);
  });
});
