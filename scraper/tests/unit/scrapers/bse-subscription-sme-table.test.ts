/**
 * Row E-sub-bse-fixed-price-zero. BSE's own demand-schedule page reads an issue flagged S/BS
 * (`Pubissues_BSEDemSchd_GrShoe_ng` `is_green_shoe`) from `Pubissues_GetBkbldgCatdem_PAR_bbnew_ng`
 * `table1`, not from the book-built `table2`. The table layout (SRNo, col2..col5, "Total") comes
 * from that page's template; no live fixed-price response could be captured (BSE refuses the
 * build sandbox), so the rows below are CONSTRUCTED in that layout, not a capture.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, afterEach } from 'vitest';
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
});

/**
 * The rows are BSE's own, captured for IPO 8167 on 24 Dec 2026 13:38 IST: bids, but no shares
 * offered and no times. The detail values are BSE's for 8167, read the same day: issue 56,51,200,
 * largest QIB bid 51,07,200 (so market maker 5,44,000), and a blank price band (fixed price).
 */
const captured = JSON.parse(readFileSync(new URL('../../fixtures/bse-sme-demand-8167-20261224.json', import.meta.url), 'utf8'));
const DETAIL = {
  Issue_Size_No_of_shares: '5651200',
  Maximum_Bid_Quantity_For_Qualified_Institutional_Investors: '5107200',
  Price_Band: '',
};
type Row = Record<string, string>;

function stub8167(edit: (rows: Row[]) => Row[] = (r) => r, extra: Record<string, unknown> = {}) {
  const sme = (name: string) => ({ table1: edit(captured[name].table1.map((r: Row) => ({ ...r }))) });
  return stubBse({
    Pubissues_GetBkbldgCatdem_ng: captured.Pubissues_GetBkbldgCatdem_ng,
    Pubissues_BSEDemSchd_GrShoe_ng: { table: [{ is_green_shoe: 'S' }] },
    Pubissues_GetBkbldgCatdem_PAR_bbnew_ng: sme('Pubissues_GetBkbldgCatdem_PAR_bbnew_ng'),
    Pubissues_GetBkbldgCatdem_PAR_ng: sme('Pubissues_GetBkbldgCatdem_PAR_ng'),
    ...extra,
  });
}
const read = (detail: object | null = DETAIL) => fetchBSESubscription(8167, 'Maharaja Polyfab', (detail ?? {}) as never);
const atTotal = (patch: Row) => (rows: Row[]) => rows.map((r) => (r.col2 === 'Total' ? { ...r, ...patch } : r));

describe('fetchBSESubscription: BSE prints the bids but no shares offered and no times', () => {
  it('computes the total on the whole issue, market maker in both, with no category figures', async () => {
    stub8167();
    const sub = await read();
    expect(sub).toMatchObject({
      totalSubscription: 1.13,
      sharesOffered: 5651200,
      totalSharesBid: 6372800,
      computedFromBids: true,
      timestamp: '2026-12-24T08:08:11.000Z',
    });
    expect(sub?.fetchTimed).toBeUndefined();
    for (const key of ['qibSubscription', 'niiSubscription', 'retailSubscription', 'employeeSubscription', 'qibSharesBid', 'retailSharesBid']) {
      expect(sub).not.toHaveProperty(key);
    }
  });

  it('a printed total wins, whichever table prints it', async () => {
    stub8167(undefined, {
      Pubissues_GetBkbldgCatdem_PAR_ng: { table1: [row('', 'Total', '5107200', '6000000', '1.1700')] },
    });
    const sub = await read();
    expect(sub?.totalSubscription).toBe(1.17);
    expect(sub).not.toHaveProperty('computedFromBids');
  });

  const blank: Array<[string, (rows: Row[]) => Row[], object | null]> = [
    ['the share count is missing', (r) => r, { ...DETAIL, Issue_Size_No_of_shares: '' }],
    ['the market maker portion is unknown', (r) => r, { ...DETAIL, Maximum_Bid_Quantity_For_Qualified_Institutional_Investors: '' }],
    ['the book does not show the market maker\'s bid', (r) => r.map((x) => (x.col4 === '544000' ? { ...x, col4: '500000' } : x.col2 === 'Total' ? { ...x, col4: '6328800' } : x)), DETAIL],
    ['the market maker\'s shares are not one application', (r) => r.map((x) => (x.col4 === '544000' ? { ...x, col8: '3' } : x)), DETAIL],
    ['the issue is book-built, so an anchor part may sit in the issue', (r) => r, { ...DETAIL, Price_Band: '80.00-84.00' }],
    ['the categories do not add up to the total', atTotal({ col4: '7000000' }), DETAIL],
    ['BSE printed a times figure on a category', (r) => r.map((x) => (x.SRNo === '1' ? { ...x, col5: '0.0000' } : x)), DETAIL],
    ['the book carries no readable time', atTotal({ Maxdt: '' }), DETAIL],
    ['BSE printed a shares offered figure', atTotal({ col3: '5107200' }), DETAIL],
  ];
  it.each(blank)('stays blank when %s', async (_name, edit, detail) => {
    stub8167(edit);
    expect(await read(detail)).toBeNull();
  });
});
