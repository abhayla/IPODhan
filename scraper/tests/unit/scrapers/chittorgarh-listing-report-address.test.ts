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
    // Each category: page 1 (3 rows) + page 2 (the same 3, stop). Never 40 pages.
    expect(calls).toHaveLength(4);
    expect(calls.every((u) => u.includes('/all?'))).toBe(true);
  });

  it('a window whose first page is already known from an overlapping window still reads its later pages', async () => {
    vi.useFakeTimers();
    const [a, b, c] = fixture.reportTableData;
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const u = String(url);
        calls.push(u);
        const page = Number(u.split('/data-read/25/')[1].split('/')[0]);
        const sme = u.includes('/sme/');
        const second = u.includes('/2025-26/');
        // window 1 (2026-27): one page [a]. Window 2 (2025-26): real paging, [a] then [b] then [c].
        let rows: unknown[] = [];
        if (!sme && !second) rows = page === 1 ? [a] : [];
        if (!sme && second) rows = page === 1 ? [a] : page === 2 ? [b] : page === 3 ? [c] : [];
        return { ok: true, status: 200, json: async () => ({ reportTableData: rows }) };
      })
    );
    const pending = fetchChittorgarhListingRows([
      { year: 2026, range: '2026-27' },
      { year: 2026, range: '2025-26' },
    ]);
    await vi.runAllTimersAsync();
    expect((await pending).map((r) => r.slug).sort()).toEqual(
      [a, b, c].map((r: Record<string, string>) => r['~urlrewrite_folder_name']).sort()
    );
  });
});
