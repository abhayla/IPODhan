import { describe, it, expect } from 'vitest';
import { report82YearsFor, fetchReport82Merged } from '../../../src/scrapers/chittorgarh-scraper.js';

/**
 * Report 82 is keyed by calendar year. Measured against the live endpoint on
 * 2026-12-13 (read-only): /2027/2027-28/ returns 0 rows while /2026/2026-27/ holds
 * every 2026 issue, including the ones that open 16-18 Dec 2026 and list after
 * 1 Jan 2027. A reader that asks only for "this year" goes blind on 1 January.
 */
type Row = Record<string, unknown>;
const row = (slug: string, open: string): Row => ({
  Company: slug,
  '~URLRewrite_Folder_Name': slug,
  '~Issue_Open_Date': open,
});

function fakeReport(pagesByYear: Record<number, Row[][]>) {
  const calls: Array<{ page: number; perPage: number; category: string; year: number }> = [];
  const fetchPage = async (page: number, perPage: number, category: string, year: number) => {
    calls.push({ page, perPage, category, year });
    const pages = pagesByYear[year];
    if (!pages) throw new Error(`HTTP 503 for ${year}`);
    return { msg: 1, reportTableData: pages[page - 1] ?? [] } as never;
  };
  return { calls, fetchPage };
}

describe('report82YearsFor', () => {
  it('reads only the current year from April to December', () => {
    expect(report82YearsFor(new Date('2026-12-12T10:00:00Z'))).toEqual([2026]);
    expect(report82YearsFor(new Date('2026-04-01T00:00:00+05:30'))).toEqual([2026]);
  });

  it('reads the previous year too from January to March', () => {
    expect(report82YearsFor(new Date('2027-01-01T00:00:00+05:30'))).toEqual([2027, 2026]);
    expect(report82YearsFor(new Date('2027-03-31T23:59:00+05:30'))).toEqual([2027, 2026]);
  });

  it('uses the IST calendar, not UTC', () => {
    // 31 Dec 2026 19:00 UTC is already 1 Jan 2027 00:30 IST.
    expect(report82YearsFor(new Date('2026-12-31T19:00:00Z'))).toEqual([2027, 2026]);
    expect(report82YearsFor(new Date('2026-12-31T18:00:00Z'))).toEqual([2026]);
  });
});

describe('fetchReport82Merged', () => {
  it('makes one call in December and returns that answer untouched', async () => {
    const { calls, fetchPage } = fakeReport({ 2026: [[row('a', '2026-12-16')]] });
    const out = await fetchReport82Merged(new Date('2026-12-12T10:00:00Z'), fetchPage);
    expect(calls).toEqual([{ page: 1, perPage: 10, category: 'all', year: 2026 }]);
    expect(out.reportTableData).toHaveLength(1);
  });

  it('on 1 Jan 2027 an empty new year still yields the December 2026 issues', async () => {
    const { calls, fetchPage } = fakeReport({
      2027: [[]],
      2026: [
        [row('svatantra', '2026-12-16'), row('b', '2026-12-10')],
        [row('c', '2026-11-20'), row('d', '2026-10-01')],
        [row('old', '2026-06-01')],
        [row('never-read', '2026-05-01')],
      ],
    });
    const out = await fetchReport82Merged(new Date('2027-01-01T00:30:00+05:30'), fetchPage);
    const slugs = (out.reportTableData as unknown as Row[]).map(r => r['~URLRewrite_Folder_Name']);
    expect(slugs).toEqual(['svatantra', 'b', 'c', 'd', 'old']);
    // Stops at the first page with nothing inside the 120-day lookback.
    expect(calls.filter(c => c.year === 2026).map(c => c.page)).toEqual([1, 2, 3]);
    expect((out as { error?: unknown }).error).toBeUndefined();
  });

  it('keeps one row when both years carry the same issue', async () => {
    const { fetchPage } = fakeReport({
      2027: [[row('x', '2027-01-05')]],
      2026: [[row('x', '2027-01-05'), row('y', '2026-12-28')], []],
    });
    const out = await fetchReport82Merged(new Date('2027-01-10T10:00:00Z'), fetchPage);
    expect((out.reportTableData as unknown as Row[]).map(r => r['~URLRewrite_Folder_Name'])).toEqual(['x', 'y']);
  });

  it('stops when a prior-year page adds nothing new (the endpoint repeats its last page)', async () => {
    const page = [row('p', '2026-12-20')];
    const { calls, fetchPage } = fakeReport({ 2027: [[]], 2026: [page, page, page] });
    await fetchReport82Merged(new Date('2027-01-02T10:00:00Z'), fetchPage);
    expect(calls.filter(c => c.year === 2026)).toHaveLength(2);
  });

  it('keeps the current year when the prior-year read fails', async () => {
    const { fetchPage } = fakeReport({ 2027: [[row('n', '2027-01-04')]] });
    const out = await fetchReport82Merged(new Date('2027-01-06T10:00:00Z'), fetchPage);
    expect(out.reportTableData).toHaveLength(1);
    expect((out as { priorYearsFailed?: number[] }).priorYearsFailed).toEqual([2026]);
  });

  it('with a lookback in December it reads the prior year back to the cutoff and merges both', async () => {
    const { calls, fetchPage } = fakeReport({
      2026: [[row('cur', '2026-12-10')]],
      2025: [[row('nov', '2025-11-20'), row('dec', '2025-12-17')], [row('too-old', '2025-06-01')], [row('never', '2025-05-01')]],
    });
    const out = await fetchReport82Merged(new Date('2026-12-14T10:00:00Z'), fetchPage, { lookbackDays: 420 });
    const slugs = (out.reportTableData as unknown as Row[]).map(r => r['~URLRewrite_Folder_Name']);
    expect(slugs).toEqual(['cur', 'nov', 'dec', 'too-old']);
    expect(calls.some(c => c.year === 2025)).toBe(true);
  });

  it('a wide lookback that hits the page ceiling is a failed prior-year read, never a silent short list', async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      const fetchPage = async (_p: number, _n: number, _c: string, year: number) =>
        (year === 2026
          ? { msg: 1, reportTableData: [row('cur', '2026-12-10')] }
          : { msg: 1, reportTableData: [row(`r${n++}`, '2025-12-20')] }) as never;
      const pending = fetchReport82Merged(new Date('2026-12-14T10:00:00Z'), fetchPage, { lookbackDays: 420 });
      await vi.advanceTimersByTimeAsync(60000);
      const out = await pending;
      expect((out as { priorYearsFailed?: number[] }).priorYearsFailed).toEqual([2025]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('without a lookback December reads the current year only', async () => {
    const { calls, fetchPage } = fakeReport({ 2026: [[row('cur', '2026-12-10')]] });
    await fetchReport82Merged(new Date('2026-12-14T10:00:00Z'), fetchPage);
    expect(calls.every(c => c.year === 2026)).toBe(true);
  });

  it('names no failed year when every read worked', async () => {
    const { fetchPage } = fakeReport({ 2027: [[row('n', '2027-01-04')]], 2026: [[row('o', '2026-12-30')], []] });
    const out = await fetchReport82Merged(new Date('2027-01-06T10:00:00Z'), fetchPage);
    expect((out as { priorYearsFailed?: number[] }).priorYearsFailed).toBeUndefined();
  });

  it('returns a current-year error untouched, never hidden behind prior-year rows', async () => {
    const calls: number[] = [];
    const fetchPage = async (_p: number, _n: number, _c: string, year: number) => {
      calls.push(year);
      return (year === 2027
        ? { msg: 0, error: 'Invalid API Call2027-10-01', reportTableData: [] }
        : { msg: 1, reportTableData: [row('a', '2026-12-16')] }) as never;
    };
    const out = await fetchReport82Merged(new Date('2027-01-06T10:00:00Z'), fetchPage);
    expect((out as { error?: unknown }).error).toBe('Invalid API Call2027-10-01');
    expect(out.reportTableData).toHaveLength(0);
    expect(calls).toEqual([2027]);
  });

  it('does not stop the walk on a page whose rows carry no open date', async () => {
    const undated = (slug: string): Row => ({ Company: slug, '~URLRewrite_Folder_Name': slug, 'Opening Date': '' });
    const { fetchPage } = fakeReport({
      2027: [[]],
      2026: [[undated('u1'), undated('u2')], [row('dec', '2026-12-20')], []],
    });
    const out = await fetchReport82Merged(new Date('2027-01-02T10:00:00Z'), fetchPage);
    expect((out.reportTableData as unknown as Row[]).map(r => r['~URLRewrite_Folder_Name'])).toEqual(['u1', 'u2', 'dec']);
  });

  it('treats an error answer on a prior-year page as a failed read, keeping the current year', async () => {
    const fetchPage = async (_p: number, _n: number, _c: string, year: number) =>
      (year === 2027
        ? { msg: 1, reportTableData: [row('n', '2027-01-04')] }
        : { msg: 0, error: 'Invalid API Call2026-10-01', reportTableData: [] }) as never;
    const out = await fetchReport82Merged(new Date('2027-01-06T10:00:00Z'), fetchPage);
    expect((out.reportTableData as unknown as Row[]).map(r => r['~URLRewrite_Folder_Name'])).toEqual(['n']);
  });

  it('lets a failed current-year read throw, so the caller retries', async () => {
    const { fetchPage } = fakeReport({ 2026: [[row('a', '2026-12-16')]] });
    await expect(fetchReport82Merged(new Date('2027-01-06T10:00:00Z'), fetchPage)).rejects.toThrow('503');
  });
});
