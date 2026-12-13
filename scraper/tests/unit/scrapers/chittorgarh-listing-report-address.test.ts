/**
 * A38: the listing report (Chittorgarh report 25) answers zero rows unless the last
 * path segment is `all`. Fixture: three verbatim rows captured live 2026-12-14 04:43 IST
 * from `.../25/1/10/2026/2026-27/0/mainboard/all` (119 rows; `.../mainboard/0` answered 0).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  fetchChittorgarhListingRows,
  listingReportUrl,
  parseListingReportRows,
} from '../../../src/scrapers/chittorgarh-listing-scraper.js';

const fixture = JSON.parse(
  readFileSync(path.join(process.cwd(), 'tests', 'fixtures', 'listing', 'report25-mainboard-2026-all-segment.json'), 'utf8')
);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('listing report address (A38)', () => {
  it('asks for the `all` sub-category, never `0`', () => {
    const url = listingReportUrl('mainboard', 2026, '2026-27', 10, 1);
    expect(url).toBe(fixture.url);
    expect(url).not.toMatch(/\/mainboard\/0\?/);
  });

  it('parses the rows the site serves today (plain-number gains, no ~isin key)', () => {
    const rows = parseListingReportRows(fixture.reportTableData);
    expect(rows).toHaveLength(3);
    const integris = rows.find((r) => r.slug === 'integris-medtech-ipo')!;
    expect(integris.isin).toBe('INE05GT01023');
    expect(integris.issuePrice).toBe(473);
    expect(integris.listingClose).toBe(502.95);
    expect(integris.listingGainPct).toBe(6.33);
    expect(integris.listingDate).toBe('11-Dec-2026');
  });

  it('stops asking for a year once a page adds nothing new (every page number repeats the year)', async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(String(url));
        return { ok: true, status: 200, json: async () => ({ reportTableData: fixture.reportTableData }) };
      })
    );
    const pending = fetchChittorgarhListingRows([{ year: 2026, range: '2026-27' }]);
    await vi.runAllTimersAsync();
    const rows = await pending;
    expect(rows).toHaveLength(3);
    // mainboard: page 1 (3 new) + page 2 (0 new, stop); sme: page 1 (0 new, stop).
    expect(calls).toHaveLength(3);
    expect(calls.every((u) => u.includes('/all?'))).toBe(true);
  });
});
