/**
 * Row E-sub-bse-fixed-price-zero. BSE's own demand-schedule page reads an issue flagged S/BS
 * (`Pubissues_BSEDemSchd_GrShoe_ng` `is_green_shoe`) from `Pubissues_GetBkbldgCatdem_PAR_bbnew_ng`
 * `table1`, not from the book-built `table2`. The table layout (SRNo, col2..col5, "Total") comes
 * from that page's template; no live fixed-price response could be captured (BSE refuses the
 * build sandbox), so the rows below are CONSTRUCTED in that layout, not a capture.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import logger from '../../../src/utils/logger.js';
import { fetchBSESubscription } from '../../../src/scrapers/bse-api-scraper.js';

const row = (SRNo: string, col2: string, col3: string, col4: string, col5: string) => ({
  SRNo,
  col2,
  col3,
  col4,
  col5,
  Maxdt: '12/23/2026 03:00:00 PM',
});
const ZERO = { table2: [row('1', 'Qualified Institutional Buyers (QIBs)', '0', '0', '0.0000'), row('', 'Total', '1000', '0', '0.0000')] };

function stubBse(routes: Record<string, unknown>) {
  const fetchMock = vi.fn(async (url: string) => {
    const key = Object.keys(routes).find((k) => url.includes(`/${k}/w`));
    return { ok: true, json: async () => (key ? routes[key] : {}) } as Response;
  });
  vi.stubGlobal('fetch', fetchMock);
  return () => fetchMock.mock.calls.map((c) => String(c[0]).split('/api/')[1].split('/w')[0]);
}

afterEach(() => vi.unstubAllGlobals());

describe('fetchBSESubscription: the SME demand table', () => {
  it('reads the SME table when the book-built table is all zeros and BSE flags the issue S', async () => {
    stubBse({
      Pubissues_GetBkbldgCatdem_ng: ZERO,
      Pubissues_BSEDemSchd_GrShoe_ng: { table: [{ is_green_shoe: 'S ' }] },
      Pubissues_GetBkbldgCatdem_PAR_bbnew_ng: {
        table: [{ unrelated: 1 }],
        table1: [
          row('1', 'Individual Investors', '500', '400', '0.8000'),
          row('2', 'Other than Individual Investors', '500', '130', '0.2600'),
          row('', 'Total', '1000', '530', '0.5300'),
        ],
      },
    });
    const sub = await fetchBSESubscription(8167, 'Maharaja Polyfab', {} as never);
    expect(sub?.totalSubscription).toBe(0.53);
    expect(sub?.totalSharesBid).toBe(530);
    // SRNo alone does not name a category in this table: an unexpected label is left blank.
    expect(sub?.qibSubscription).toBeUndefined();
    expect(sub?.niiSubscription).toBeUndefined();
  });

  it('keeps a category whose label matches its number', async () => {
    stubBse({
      Pubissues_GetBkbldgCatdem_ng: ZERO,
      Pubissues_BSEDemSchd_GrShoe_ng: { table: [{ is_green_shoe: 'BS' }] },
      Pubissues_GetBkbldgCatdem_PAR_bbnew_ng: {
        table1: [
          row('2', 'Non Institutional Investors', '500', '600', '1.2000'),
          row('3', 'Retail Individual Investors (RIIs)', '500', '900', '1.8000'),
          row('', 'Total', '1000', '1500', '1.5000'),
        ],
      },
    });
    const sub = await fetchBSESubscription(8167, 'Maharaja Polyfab', {} as never);
    expect(sub?.niiSubscription).toBe(1.2);
    expect(sub?.retailSubscription).toBe(1.8);
  });

  it('does not call the SME table when the book-built table has bids', async () => {
    const called = stubBse({
      Pubissues_GetBkbldgCatdem_ng: { table2: [row('', 'Total', '1000', '730', '0.7300')] },
    });
    const sub = await fetchBSESubscription(8163, 'Krishna Buildspace', {} as never);
    expect(sub?.totalSubscription).toBe(0.73);
    expect(called()).toEqual(['Pubissues_GetBkbldgCatdem_ng']);
  });

  it('keeps the zero reading (refused downstream) when BSE does not flag the issue', async () => {
    const called = stubBse({
      Pubissues_GetBkbldgCatdem_ng: ZERO,
      Pubissues_BSEDemSchd_GrShoe_ng: { table: [{ is_green_shoe: '' }] },
    });
    const sub = await fetchBSESubscription(8165, 'Sagar Defence', {} as never);
    expect(sub?.totalSubscription).toBe(0);
    expect(called()).not.toContain('Pubissues_GetBkbldgCatdem_PAR_bbnew_ng');
  });

  it('keeps the zero reading when the SME table has no total', async () => {
    stubBse({
      Pubissues_GetBkbldgCatdem_ng: ZERO,
      Pubissues_BSEDemSchd_GrShoe_ng: { table: [{ is_green_shoe: 'S' }] },
      Pubissues_GetBkbldgCatdem_PAR_bbnew_ng: { table1: [] },
    });
    const sub = await fetchBSESubscription(8167, 'Maharaja Polyfab', {} as never);
    expect(sub?.totalSubscription).toBe(0);
  });

  it('asks the older SME table when the newer one has nothing', async () => {
    stubBse({
      Pubissues_GetBkbldgCatdem_ng: ZERO,
      Pubissues_BSEDemSchd_GrShoe_ng: { table: [{ is_green_shoe: 'S' }] },
      Pubissues_GetBkbldgCatdem_PAR_bbnew_ng: { table1: [] },
      Pubissues_GetBkbldgCatdem_PAR_ng: { table1: [row('', 'Total', '1000', '64590', '64.5900')] },
    });
    const sub = await fetchBSESubscription(8144, 'Meta Tech Ventures', {} as never);
    expect(sub?.totalSubscription).toBe(64.59);
  });

  it('logs every row on its own short line when a table has rows but no readable total', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const rows = Array.from({ length: 23 }, (_, i) => row(String(i + 1), 'Qualified Institutional Buyers (QIBs) sub category', '12345678', '12345678', '1.0000'));
    rows.push(row('', 'Total', '1000', '530', ''));
    stubBse({
      Pubissues_GetBkbldgCatdem_ng: ZERO,
      Pubissues_BSEDemSchd_GrShoe_ng: { table: [{ is_green_shoe: 'S' }] },
      Pubissues_GetBkbldgCatdem_PAR_bbnew_ng: { table1: rows },
      Pubissues_GetBkbldgCatdem_PAR_ng: { table1: [] },
    });
    await fetchBSESubscription(8167, 'Maharaja Polyfab', {} as never);
    const calls = warn.mock.calls.filter(([, msg]) => msg === 'BSE SME demand table has rows but no readable total');
    expect(calls).toHaveLength(24);
    // The log reader prints at most 1500 characters of a line, level/time/pid/hostname included.
    for (const [fields, msg] of calls) expect(JSON.stringify({ ...(fields as object), msg }).length).toBeLessThan(1350);
    expect(calls[23][0]).toMatchObject({ ipoNo: 8167, table: 'Pubissues_GetBkbldgCatdem_PAR_bbnew_ng', row: 24, of: 24, rawRow: rows[23] });
  });
});
