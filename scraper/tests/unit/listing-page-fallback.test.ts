import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  parseListingDayTrading,
  pageNameMatchesIpo,
  listedOnToReportFormat,
} from '../../src/scrapers/chittorgarh-listing-page.js';
import {
  runListingPageFallback,
  selectPageCandidates,
  storedRowsWithoutPrice,
  MAX_LISTING_PAGE_READS,
  type PageCandidate,
} from '../../src/scrapers/listing-page-fallback.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/listing');
const pine = readFileSync(path.join(dir, 'pine-labs-pine-labs-one-cg-detail.html'), 'utf8');
const groww = readFileSync(path.join(dir, 'billionbrains-garage-ventures-groww-cg-detail.html'), 'utf8');
const pineTimeline = readFileSync(path.join(dir, 'pine-labs-pine-labs-one-cg-detail-timeline.html'), 'utf8');
const growwTimeline = readFileSync(path.join(dir, 'billionbrains-garage-ventures-groww-cg-detail-timeline.html'), 'utf8');

const ipo = (over: Partial<PageCandidate>): PageCandidate => ({
  id: 'id-1',
  companyName: 'Pine Labs (Pine Labs One)',
  slug: 'pine-labs-pine-labs-one',
  symbol: null,
  isin: null,
  segment: 'MAINBOARD',
  offeringType: 'IPO',
  status: 'LISTED',
  openDate: '2025-11-07',
  closeDate: '2025-11-11',
  listingDate: '2025-11-14',
  priceRangeMax: 221,
  issueSize: null,
  verifierUrl: 'https://www.chittorgarh.com/ipo/pine-labs-ipo/2487/',
  listingPriceHistorical: null,
  ...over,
});

describe('parseListingDayTrading (real Pine Labs and Groww pages)', () => {
  it('reads BSE last trade first, NSE second, issue price, listed-on and title company', () => {
    const p = parseListingDayTrading(pine)!;
    expect(p.listingClose).toBe(251.3);
    expect(p.closeExchange).toBe('BSE');
    expect(p.issuePrice).toBe(221);
    expect(p.listedOn).toBe('14-Nov-2025');
    expect(p.pageCompany).toBe('Pine Labs (Pine Labs One)');
  });
  it('reads the Groww page', () => {
    const p = parseListingDayTrading(groww)!;
    expect(p.listedOn).toBe('12-Nov-2025');
    expect(p.listingClose).toBeGreaterThan(0);
  });
  it('reads the listing date from the timeline layout Chittorgarh serves since 17 Dec (A38: Pine Labs, Groww blank on prod)', () => {
    expect(parseListingDayTrading(pineTimeline)).toMatchObject({ listedOn: '14-Nov-2025', listingClose: 251.3, closeExchange: 'BSE', pageCompany: 'Pine Labs (Pine Labs One)' });
    expect(parseListingDayTrading(growwTimeline)).toMatchObject({ listedOn: '12-Nov-2025', listingClose: 130.94 });
  });
  it('is null when the page has no listing-day table', () => {
    expect(parseListingDayTrading('<html><title>X IPO Date</title></html>')).toBeNull();
  });
  it('turns the listed-on text into the report format without a timezone', () => {
    expect(listedOnToReportFormat('Fri, Nov 14, 2025')).toBe('14-Nov-2025');
    expect(listedOnToReportFormat('Fri, 14 Nov 2025')).toBe('14-Nov-2025');
    expect(listedOnToReportFormat('')).toBeNull();
  });
});

describe('pageNameMatchesIpo: stored names carry a bracketed brand', () => {
  it('accepts the real stored names', () => {
    expect(pageNameMatchesIpo('Pine Labs (Pine Labs One)', 'Pine Labs (Pine Labs One)')).toBe(true);
    expect(pageNameMatchesIpo(parseListingDayTrading(groww)!.pageCompany, 'Billionbrains Garage Ventures (Groww)')).toBe(true);
    expect(pageNameMatchesIpo('Groww', 'Billionbrains Garage Ventures (Groww)')).toBe(true);
    expect(pageNameMatchesIpo('Acme Safezone9 Ltd.', 'Acme Safezone 9 Limited')).toBe(true);
  });
  it('refuses another company', () => {
    expect(pageNameMatchesIpo('Seshaasai Technologies Ltd.', 'Pine Labs (Pine Labs One)')).toBe(false);
    expect(pageNameMatchesIpo(null, 'Pine Labs (Pine Labs One)')).toBe(false);
  });
});

describe('selectPageCandidates', () => {
  it('reads only skipped IPOs with no price above 0, newest listing first', () => {
    const a = ipo({ id: 'a', listingDate: '2025-11-14' });
    const b = ipo({ id: 'b', listingDate: '2026-07-06' });
    const priced = ipo({ id: 'c' });
    const historical = ipo({ id: 'd', listingPriceHistorical: '120.50' });
    const stored = new Map([['c', { dataSource: 'SCRAPER', listingPrice: 99 }]]);
    const got = selectPageCandidates(new Set(['a', 'b', 'c', 'd']), [a, b, priced, historical], stored);
    expect(got.map((i) => i.id)).toEqual(['b', 'a']);
  });
  it('never reads an IPO that has a stored row, even one with price 0 or null, and names it instead', () => {
    const a = ipo({ id: 'a', companyName: 'Zero Row' });
    const stored = new Map([['a', { dataSource: 'MANUAL', listingPrice: 0 }]]);
    expect(selectPageCandidates(new Set(['a']), [a], stored)).toHaveLength(0);
    expect(storedRowsWithoutPrice(new Set(['a']), [a], stored)).toEqual(['Zero Row']);
  });
});

describe('runListingPageFallback', () => {
  const noSleep = { pageIsOwn: async () => true, sleep: async () => {}, pageGapMs: 0 };
  it('prices an IPO report 25 does not carry from its own page', async () => {
    const fetchDetailHtml = vi.fn(async () => pine);
    const r = await runListingPageFallback([ipo({})], new Map(), { fetchDetailHtml, ...noSleep });
    expect(r.records).toHaveLength(1);
    expect(r.records[0].record.listingPrice).toBe(251.3);
    expect(r.records[0].record.issuePrice).toBe(221);
    expect(r.records[0].record.listingDate).toBe('2025-11-14');
    expect(r.records[0].record.dataSource).toBe('SCRAPER');
  });
  it('prices Pine Labs from the timeline-layout page (new IPO, no tool run)', async () => {
    const r = await runListingPageFallback([ipo({})], new Map(), { fetchDetailHtml: async () => pineTimeline, ...noSleep });
    expect(r.skipped['page-no-listing-date']).toBeUndefined();
    expect(r.records).toHaveLength(1);
    expect(r.records[0].record.listingPrice).toBe(251.3);
  });
  it('a page the stored-link judge refuses writes no listing price (OD-252)', async () => {
    const pageIsOwn = vi.fn(async () => false);
    const r = await runListingPageFallback([ipo({})], new Map(), { ...noSleep, fetchDetailHtml: async () => pine, pageIsOwn });
    expect(pageIsOwn).toHaveBeenCalledWith('id-1', ipo({}).verifierUrl, pine);
    expect(r.records).toHaveLength(0);
    expect(r.skipped['page-link-unsafe']).toEqual(['Pine Labs (Pine Labs One)']);
  });
  it('refuses a page of another company', async () => {
    const r = await runListingPageFallback([ipo({ companyName: 'Seshaasai Technologies Ltd.' })], new Map(), { fetchDetailHtml: async () => pine, ...noSleep });
    expect(r.records).toHaveLength(0);
    expect(r.skipped['page-name-mismatch']).toEqual(['Seshaasai Technologies Ltd.']);
  });
  it('refuses a page whose listing date is 60 days from the stored one, even when the IPO has an ISIN and symbol', async () => {
    const r = await runListingPageFallback([ipo({ listingDate: '2026-01-13', isin: 'INE0XXX01011', symbol: 'PINELABS' })], new Map(), { fetchDetailHtml: async () => pine, ...noSleep });
    expect(r.records).toHaveLength(0);
    expect(r.skipped['listing-date-mismatch']).toEqual(['Pine Labs (Pine Labs One)']);
  });
  it('keeps an exchange or admin price', async () => {
    const stored = new Map([['id-1', { dataSource: 'MANUAL', listingPrice: 250 }]]);
    const r = await runListingPageFallback([ipo({})], stored, { fetchDetailHtml: async () => pine, ...noSleep });
    expect(r.records).toHaveLength(0);
  });
  it('names a row with no page link and reads nothing for it', async () => {
    const fetchDetailHtml = vi.fn(async () => pine);
    const r = await runListingPageFallback([ipo({ verifierUrl: null, companyName: 'Twinkle Papers' })], new Map(), { fetchDetailHtml, ...noSleep });
    expect(fetchDetailHtml).not.toHaveBeenCalled();
    expect(r.skipped['no-page-link']).toEqual(['Twinkle Papers']);
  });
  it('reads at most 10 pages a run and lists the rest as unread', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ipo({ id: `i${i}`, companyName: `Co ${i}` }));
    const fetchDetailHtml = vi.fn(async () => pine);
    const r = await runListingPageFallback(many, new Map(), { fetchDetailHtml, ...noSleep });
    expect(fetchDetailHtml).toHaveBeenCalledTimes(MAX_LISTING_PAGE_READS);
    expect(r.unread).toHaveLength(2);
  });
  it('stops after 3 consecutive fetch failures', async () => {
    const many = Array.from({ length: 6 }, (_, i) => ipo({ id: `i${i}`, companyName: `Co ${i}` }));
    const fetchDetailHtml = vi.fn(async () => {
      throw new Error('HTTP 503');
    });
    const r = await runListingPageFallback(many, new Map(), { fetchDetailHtml, ...noSleep });
    expect(fetchDetailHtml).toHaveBeenCalledTimes(3);
    expect(r.skipped['page-fetch-failed']).toHaveLength(3);
    expect(r.unread).toHaveLength(3);
  });
});
