import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  parsePriceBand,
  parseBSEDate,
  parseLeadManagers,
  computeBSEIssueSize,
  deriveBSEStatus,
  parseIssuePeriod,
  parseSubTimes,
  parseBSERegistrar,
  mapBSEToScrapedIPO,
  mapBSEDetailToScrapedIPO,
  mapBSESubscription,
  scrapeBSEViaAPI,
  fetchBSEBoard,
  isBseIpoBoardRow,
  summarizeBSEApiResult,
  type BSEListRow,
  type BSEDetailRow,
  type BSEApiScrapeResult,
  type BSESubscriptionRow,
} from '../../../src/scrapers/bse-api-scraper.js';
import { validateIPOData, validateSubscriptionData } from '../../../src/utils/validators.js';
import { istDateIso } from '../../../src/scheduler/due-step-cycle.js';
import { logger } from '../../../src/utils/logger.js';
import { checkIssueSizeSegmentFloor, ISSUE_SIZE_FLOOR_RUPEES } from '../../../../scripts/lib/detection-floor-checks.mjs';

/** Real-shaped fixtures from the live BSE JSON API (Susan Electricals, IPO_NO 7770). */
const LIST_ROW: BSEListRow = {
  Scrip_name: 'SUSAN ELECTRICALS INDIA LIMITED',
  Start_Dt: '2026-06-11T00:00:00',
  End_Dt: '2026-06-15T00:00:00',
  Status: 'L',
  IR_flag: 'IPO',
  IR_FLAG_FULL: 'Book Building',
  IPO_NO: 7770,
  Scrip_cd: 4627,
};
const DETAIL_ROW: BSEDetailRow = {
  IPO_NO: '7770',
  ScripCode: '4627',
  ScripName: 'SUSAN ELECTRICALS INDIA LIMITED',
  Symbol: 'SUSAN',
  Issue_Period: '11 Jun 2026 to 15 Jun 2026',
  Issue_Size_No_of_shares: '4019000',
  Price_Band: '120.00-127.00',
  Face_Value: '10.00',
  Market_Lot: '1000',
  Minimum_Bid_Quantity: '1000',
  Registrar: 'Bigshare Services Pvt Ltd',
  Book_Running_Lead_Manager: 'Beeline Capital Advisors Pvt Ltd',
  Co_Book_Running_Lead_Manager: '',
};

describe('parsePriceBand', () => {
  it('parses "120.00-127.00" → {min:120, max:127}', () => {
    expect(parsePriceBand('120.00-127.00')).toEqual({ min: 120, max: 127 });
  });
  it('returns empty object for blank / fixed-price dash', () => {
    expect(parsePriceBand('')).toEqual({});
    expect(parsePriceBand('-')).toEqual({});
  });
  it('T-308: a lone single price is NOT a real band -- returns {} rather than collapsing min===max', () => {
    expect(parsePriceBand('95.00')).toEqual({});
  });
  it('a lone price on a FIXED-PRICE issue (board flag) is min = max = that price', () => {
    expect(parsePriceBand('77.00', { fixedPrice: true })).toEqual({ min: 77, max: 77 });
  });
  it('a FIXED-PRICE issue that BSE prints as "77.00-77.00" still parses', () => {
    expect(parsePriceBand('77.00-77.00', { fixedPrice: true })).toEqual({ min: 77, max: 77 });
  });
  it('fixedPrice never invents a price from blank or dash', () => {
    expect(parsePriceBand('', { fixedPrice: true })).toEqual({});
    expect(parsePriceBand('-', { fixedPrice: true })).toEqual({});
  });
});

describe('a reversed band is refused, never turned round (requirement 4.3)', () => {
  const REVERSED: BSEDetailRow = { ...DETAIL_ROW, Price_Band: '120.00-100.00' };
  const REASON = 'BAND_MAX_BELOW_MIN: band max 100 is below min 120';

  it('yields no price, with the reason, for a book-built and a fixed-price issue', () => {
    expect(parsePriceBand('120.00-100.00')).toEqual({ refused: REASON });
    expect(parsePriceBand('120.00-100.00', { fixedPrice: true })).toEqual({ refused: REASON });
  });

  it('saves the rest of the record without a band and records the refusal', () => {
    const warn = vi.spyOn(logger, 'warn');
    const ipo = mapBSEToScrapedIPO(LIST_ROW, REVERSED);
    expect(ipo.priceRangeMin).toBeUndefined();
    expect(ipo.priceRangeMax).toBeUndefined();
    expect(ipo.issueSize).toBeUndefined();
    expect(ipo.lotSize).toBe(1000);
    expect(ipo.sourceKeys?.[0].attrs).toMatchObject({ priceMin: null, priceMax: null });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ ipoNo: '7770', priceBand: '120.00-100.00', reason: REASON }),
      expect.stringContaining('price band refused')
    );
    warn.mockRestore();
  });

  it('keeps the record on the detail-only path, without a band', () => {
    const ipo = mapBSEDetailToScrapedIPO(REVERSED);
    expect(ipo?.companyName).toBe('SUSAN ELECTRICALS INDIA LIMITED');
    expect(ipo?.priceRangeMin).toBeUndefined();
  });
});

describe('a comma inside a number never cuts the band (requirement 4.3)', () => {
  it('reads both ends of a band printed with thousands commas', () => {
    expect(parsePriceBand('980-1,080')).toEqual({ min: 980, max: 1080 });
    expect(parsePriceBand('1,020.00-1,080.00')).toEqual({ min: 1020, max: 1080 });
    expect(parsePriceBand('1,00,000-1,05,000')).toEqual({ min: 100000, max: 105000 });
    expect(parsePriceBand('1,080', { fixedPrice: true })).toEqual({ min: 1080, max: 1080 });
  });

  it('refuses a reversed band printed with thousands commas', () => {
    expect(parsePriceBand('1,080-980')).toEqual({ refused: 'BAND_MAX_BELOW_MIN: band max 980 is below min 1080' });
    expect(parsePriceBand('1,080-1,020').refused).toContain('BAND_MAX_BELOW_MIN');
  });
});

describe('parseBSEDate', () => {
  it('takes the date part of an ISO-ish BSE date', () => {
    expect(parseBSEDate('2026-06-11T00:00:00')).toBe('2026-06-11');
  });
  it('returns null for empty', () => {
    expect(parseBSEDate('')).toBeNull();
  });
});

describe('parseLeadManagers', () => {
  it('combines BRLM + co-managers on the # separator, trims and dedups', () => {
    // T-403 T2: this used to assert that 'A Capital, B Securities' split into
    // two managers. BSE's real separator is `#` (verified on the Skyways
    // payload); splitting again on punctuation FRAGMENTS legitimate names —
    // 'Nuvama Wealth Management, Limited' would become two managers and
    // silently inflate the count the nightly m_brlm_count check compares
    // against. A comma inside a name is now kept.
    expect(parseLeadManagers('A Capital#B Securities', 'A Capital')).toEqual([
      'A Capital',
      'B Securities',
    ]);
    expect(parseLeadManagers('Nuvama Wealth Management, Limited', '')).toEqual([
      'Nuvama Wealth Management, Limited',
    ]);
  });
  it('strips the ^address|email blob BSE packs onto each name', () => {
    expect(parseLeadManagers('Beeline Capital Advisors Pvt Ltd^4th Floor, ...||||x@y.com', '')).toEqual([
      'Beeline Capital Advisors Pvt Ltd',
    ]);
  });
  it('returns [] when none', () => {
    expect(parseLeadManagers('', '')).toEqual([]);
  });
});

describe('parseBSERegistrar — name only, capped to varchar(100)', () => {
  it('extracts the name before the ^address|email blob', () => {
    const raw = 'Mudra RTA Ventures Private Limited^B-117, 3rd Floor, DDA Shed,\nOkhla, New Delhi – 110020.||||||||ipo@mudrarta.com';
    expect(parseBSERegistrar(raw)).toBe('Mudra RTA Ventures Private Limited');
  });
  it('passes a plain name through; null for blank', () => {
    expect(parseBSERegistrar('Bigshare Services Pvt Ltd')).toBe('Bigshare Services Pvt Ltd');
    expect(parseBSERegistrar('')).toBeNull();
    expect(parseBSERegistrar(undefined)).toBeNull();
  });
  it('never exceeds 100 chars (column width)', () => {
    expect(parseBSERegistrar('X'.repeat(250))!.length).toBeLessThanOrEqual(100);
  });
});

describe('computeBSEIssueSize (W-109: floor-of-band price, never the cap)', () => {
  it('shares × FLOOR-band price (in rupees), guarded', () => {
    // T-403 fixture used to assert 4,019,000 x 127 (cap) = 510,413,000; the
    // exchange share count is the count at the floor, so the correct total
    // uses the floor price 120.
    expect(computeBSEIssueSize(4019000, 120)).toBe(482280000);
  });
  it('0 when shares or price missing/zero', () => {
    expect(computeBSEIssueSize(0, 120)).toBe(0);
    expect(computeBSEIssueSize(4019000, undefined)).toBe(0);
  });
  it('W-109 (round-8, Glass Wall Systems): floor-priced total, never cap-priced', () => {
    // 23,702,094 sh x band 172-182. Real filing total (floor):
    // 23,702,094 x 172 = 4,076,760,168. Never the cap-multiplied
    // 23,702,094 x 182 = 4,313,781,108, which appears nowhere in the filing.
    expect(computeBSEIssueSize(23702094, 172)).toBe(4076760168);
    expect(computeBSEIssueSize(23702094, 172)).not.toBe(4313781108);
  });
});

describe('deriveBSEStatus', () => {
  it('UPCOMING before the window, OPEN inside, CLOSED after', () => {
    expect(deriveBSEStatus('2026-06-11', '2026-06-15', '2026-06-10')).toBe('UPCOMING');
    expect(deriveBSEStatus('2026-06-11', '2026-06-15', '2026-06-11')).toBe('OPEN');
    expect(deriveBSEStatus('2026-06-11', '2026-06-15', '2026-06-13')).toBe('OPEN');
    expect(deriveBSEStatus('2026-06-11', '2026-06-15', '2026-06-15')).toBe('OPEN');
    expect(deriveBSEStatus('2026-06-11', '2026-06-15', '2026-06-16')).toBe('CLOSED');
  });
  it('defaults to UPCOMING when a date is missing', () => {
    expect(deriveBSEStatus(null, '2026-06-15', '2026-06-13')).toBe('UPCOMING');
    expect(deriveBSEStatus('2026-06-11', null, '2026-06-13')).toBe('UPCOMING');
  });
});

describe('mapBSEToScrapedIPO: fixed-price issues (board IR_FLAG_FULL)', () => {
  // Shape assumption (UNVERIFIED against a live capture; BSE returns 403 from
  // cloud): a fixed-price issue's detail row carries its one price in Price_Band.
  it('IR_FLAG_FULL "Fixed Price" + lone Price_Band -> min = max', () => {
    const ipo = mapBSEToScrapedIPO(
      { ...LIST_ROW, IR_FLAG_FULL: 'Fixed Price' },
      { ...DETAIL_ROW, Price_Band: '77.00' },
    );
    expect(ipo.priceRangeMin).toBe(77);
    expect(ipo.priceRangeMax).toBe(77);
  });
  it('IR_FLAG_FULL "Book Building" + lone Price_Band stays unset (T-308)', () => {
    const ipo = mapBSEToScrapedIPO(
      { ...LIST_ROW, IR_FLAG_FULL: 'Book Building' },
      { ...DETAIL_ROW, Price_Band: '77.00' },
    );
    expect(ipo.priceRangeMin).toBeUndefined();
    expect(ipo.priceRangeMax).toBeUndefined();
  });
});

describe('mapBSEToScrapedIPO', () => {
  it('maps the full Susan detail to a valid ScrapedIPO', () => {
    const ipo = mapBSEToScrapedIPO(LIST_ROW, DETAIL_ROW);
    expect(ipo.companyName).toBe('SUSAN ELECTRICALS INDIA LIMITED');
    expect(ipo.offeringType).toBe('IPO');
    expect(ipo.listingExchange).toBe('BSE');
    expect(ipo.status).toMatch(/UPCOMING|OPEN|CLOSED|LISTED/);
    // BSE's JSON API can't determine SME vs MAINBOARD, so the mapper MUST NOT
    // assert one (the board carries both) — it leaves segment undefined so the
    // persister never overwrites an existing classification.
    expect(ipo.segment).toBeUndefined();
    expect(ipo.openDate).toBe('2026-06-11');
    expect(ipo.closeDate).toBe('2026-06-15');
    expect(ipo.priceRangeMin).toBe(120);
    expect(ipo.priceRangeMax).toBe(127);
    expect(ipo.lotSize).toBe(1000);
    expect(ipo.faceValue).toBe(10);
    expect(ipo.symbol).toBe('SUSAN');
    expect(ipo.registrar).toBe('Bigshare Services Pvt Ltd');
    expect(ipo.leadManagers).toContain('Beeline Capital Advisors Pvt Ltd');
    expect(ipo.issueSize).toBe(482280000); // 4019000 × 120 (floor, W-109)
  });

  it('produces a row the real ScrapedIPO validator accepts (persister gate)', () => {
    const result = validateIPOData(mapBSEToScrapedIPO(LIST_ROW, DETAIL_ROW));
    expect(result.success).toBe(true);
  });
});

describe('parseIssuePeriod — detail-only date source (historical IPOs have no list row)', () => {
  it('parses "DD Mon YYYY to DD Mon YYYY"', () => {
    expect(parseIssuePeriod('01 Jun 2026 to 03 Jun 2026')).toEqual({ open: '2026-06-01', close: '2026-06-03' });
    expect(parseIssuePeriod('17 Sep 2025 to 19 Sep 2025')).toEqual({ open: '2025-09-17', close: '2025-09-19' });
  });
  it('ignores a trailing "|extension note"', () => {
    expect(parseIssuePeriod('20 Mar 2026 to 06 Apr 2026|Rights Issue extended...')).toEqual({
      open: '2026-03-20',
      close: '2026-04-06',
    });
  });
  it('returns nulls for unparseable input', () => {
    expect(parseIssuePeriod('')).toEqual({ open: null, close: null });
    expect(parseIssuePeriod('whenever')).toEqual({ open: null, close: null });
  });
});

describe('mapBSEDetailToScrapedIPO — build a ScrapedIPO from detail alone (backfill)', () => {
  const MERRITRONIX: BSEDetailRow = {
    IPO_NO: '7740',
    ScripCode: '0',
    ScripName: 'Merritronix Limited',
    Symbol: 'MERRITRONIX',
    Issue_Period: '01 Jun 2026 to 03 Jun 2026',
    Issue_Size_No_of_shares: '3364000',
    Price_Band: '141.00-149.00',
    Face_Value: '10.00',
    Market_Lot: '1000',
    Registrar: 'Bigshare Services Pvt Ltd',
    Book_Running_Lead_Manager: 'GYR Capital Advisors Pvt Ltd',
  };

  it('maps a book-built historical IPO to a valid ScrapedIPO that passes the Zod gate', () => {
    const ipo = mapBSEDetailToScrapedIPO(MERRITRONIX);
    expect(ipo).not.toBeNull();
    expect(ipo!.companyName).toBe('Merritronix Limited');
    expect(ipo!.openDate).toBe('2026-06-01');
    expect(ipo!.closeDate).toBe('2026-06-03');
    expect(ipo!.priceRangeMin).toBe(141);
    expect(ipo!.priceRangeMax).toBe(149);
    expect(ipo!.lotSize).toBe(1000);
    expect(ipo!.issueSize).toBe(474324000); // 3364000 × 141 (floor, W-109)
    expect(ipo!.listingExchange).toBe('BSE');
    expect(validateIPOData(ipo!).success).toBe(true);
  });

  it('returns null for a non-book-built archive row (empty band — NCD/rights/OFS, not an IPO)', () => {
    const ncd: BSEDetailRow = { ...MERRITRONIX, Price_Band: '', Market_Lot: '1', ScripName: 'Some NCD Ltd' };
    expect(mapBSEDetailToScrapedIPO(ncd)).toBeNull();
  });

  it('returns null when the issue period cannot be parsed', () => {
    expect(mapBSEDetailToScrapedIPO({ ...MERRITRONIX, Issue_Period: '' })).toBeNull();
  });
});

describe('parseSubTimes — subscription multiple from BSE col5', () => {
  it('parses a finite non-negative number', () => {
    expect(parseSubTimes('142.6545')).toBeCloseTo(142.6545, 3);
    expect(parseSubTimes('0.0827')).toBeCloseTo(0.0827, 3);
  });
  it('returns 0 for blank / non-numeric / negative', () => {
    expect(parseSubTimes('')).toBe(0);
    expect(parseSubTimes(undefined)).toBe(0);
    expect(parseSubTimes('N/A')).toBe(0);
  });
});

describe('mapBSESubscription — category demand rows → ScrapedSubscription', () => {
  // Real shape from Pubissues_GetBkbldgCatdem_ng/w?IPO_NO=7770 (Susan).
  const ROWS: BSESubscriptionRow[] = [
    { SRNo: 'Sr.No.', col2: 'Category', col5: 'No. of times of total meant for the category', Maxdt: '6/15/2026 4:59:06 PM' },
    { SRNo: '1', col2: 'Qualified Institutional Buyers (QIBs)', col5: '142.6545', Maxdt: '6/15/2026 4:59:06 PM' },
    { SRNo: '2', col2: 'Non Institutional Investors', col5: '210.5437', Maxdt: '6/15/2026 4:59:06 PM' },
    { SRNo: '3', col2: 'Retail Individual Investors (RIIs)', col5: '207.3831', Maxdt: '6/15/2026 4:59:06 PM' },
    { SRNo: '4', col2: 'Employee Reserved', col5: '', Maxdt: '6/15/2026 4:59:06 PM' },
    { SRNo: '', col2: 'Total', col5: '191.9816', Maxdt: '6/15/2026 4:59:06 PM' },
  ];

  it('maps QIB/NII/Retail/Total and produces a row the real validator accepts', () => {
    const sub = mapBSESubscription(ROWS, 'SUSAN ELECTRICALS INDIA LIMITED');
    expect(sub).not.toBeNull();
    expect(sub!.qibSubscription).toBeCloseTo(142.6545, 2);
    expect(sub!.niiSubscription).toBeCloseTo(210.5437, 2);
    expect(sub!.retailSubscription).toBeCloseTo(207.3831, 2);
    expect(sub!.totalSubscription).toBeCloseTo(191.9816, 2);
    expect(sub!.ipoCompanyName).toBe('SUSAN ELECTRICALS INDIA LIMITED');
    expect(Number.isNaN(Date.parse(sub!.timestamp))).toBe(false);
    expect(validateSubscriptionData(sub!).success).toBe(true);
  });

  it('parses BSE Maxdt as IST, not as UTC wall-clock (T-999 class fix — verified live 2026-09-24 against IPO_NO 7992, ARMEE INFOTECH: Maxdt "9/24/2026 5:00:00 PM")', () => {
    const liveShape: BSESubscriptionRow[] = [
      { SRNo: '1', col2: 'Qualified Institutional Buyers (QIBs)', col5: '0.0022', Maxdt: '9/24/2026 5:00:00 PM' },
      { SRNo: '', col2: 'Total', col5: '0.0022', Maxdt: '9/24/2026 5:00:00 PM' },
    ];
    const sub = mapBSESubscription(liveShape, 'ARMEE INFOTECH LIMITED');
    // 5:00:00 PM IST (UTC+5:30) == 11:30:00 UTC the same day. The prior
    // `new Date(maxdt)` behavior (parsed as UTC in a TZ=UTC process) stored
    // this as 2026-09-24T17:00:00.000Z — 5h30m late — which is exactly what
    // this assertion would catch if the fix regressed.
    expect(sub!.timestamp).toBe('2026-09-24T11:30:00.000Z');
  });

  it('parses the 13:36:42 IST fixture format to 08:06:42Z (core proof: real string -> correct UTC)', () => {
    const rows: BSESubscriptionRow[] = [
      { SRNo: '1', col2: 'Qualified Institutional Buyers (QIBs)', col5: '1.5', Maxdt: '9/24/2026 1:36:42 PM' },
      { SRNo: '', col2: 'Total', col5: '1.5', Maxdt: '9/24/2026 1:36:42 PM' },
    ];
    const sub = mapBSESubscription(rows, 'X Ltd');
    expect(sub!.timestamp).toBe('2026-09-24T08:06:42.000Z');
  });

  it('returns null when there are no category data rows (header only)', () => {
    expect(mapBSESubscription([ROWS[0]], 'X Ltd')).toBeNull();
    expect(mapBSESubscription([], 'X Ltd')).toBeNull();
  });

  it('handles an early-stage IPO with low/zero demand (still valid)', () => {
    const low: BSESubscriptionRow[] = [
      { SRNo: '1', col2: 'Qualified Institutional Buyers (QIBs)', col5: '0.0827', Maxdt: '6/15/2026 16:59:06' },
      { SRNo: '', col2: 'Total', col5: '0.0827', Maxdt: '6/15/2026 16:59:06' },
    ];
    const sub = mapBSESubscription(low, 'Horizon Reclaim (India) Limited');
    expect(sub!.qibSubscription).toBeCloseTo(0.0827, 3);
    expect(validateSubscriptionData(sub!).success).toBe(true);
  });
});

describe('summarizeBSEApiResult — orchestrator ScrapedData shape + segment counts', () => {
  const ipo = (segment: 'MAINBOARD' | 'SME'): any => ({ companyName: 'X', segment });

  it('counts MAINBOARD and SME separately and carries subscriptions through', () => {
    const result: BSEApiScrapeResult = {
      ipos: [ipo('MAINBOARD'), ipo('MAINBOARD'), ipo('SME')],
      subscriptions: [{ ipoCompanyName: 'X' } as any],
      errors: [],
    };
    const s = summarizeBSEApiResult(result);
    expect(s.mainboardCount).toBe(2);
    expect(s.smeCount).toBe(1);
    expect(s.ipos).toHaveLength(3);
    expect(s.subscriptions).toHaveLength(1);
  });

  it('item 2 slice 3a: a null/blank segment counts in NEITHER bucket — never silently folded into MAINBOARD', () => {
    const result: BSEApiScrapeResult = { ipos: [{ companyName: 'Y', segment: null } as any], subscriptions: [], errors: [] };
    const s = summarizeBSEApiResult(result);
    expect(s.mainboardCount).toBe(0);
    expect(s.smeCount).toBe(0);
    // The gap between total ipos and mainboard+sme IS the "unknown segment" signal.
    expect(s.ipos).toHaveLength(1);
  });
});

describe('scrapeBSEViaAPI — fetch list + detail, map only IR_flag=IPO', () => {
  afterEach(() => vi.restoreAllMocks());

  it('fetches list → detail → subscription per IPO and returns mapped IPOs + subscriptions', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: any) => {
      const url = String(input);
      if (url.includes('IPO_HomePageDetail')) {
        return { ok: true, status: 200, json: async () => [LIST_ROW, { ...LIST_ROW, IR_flag: 'TO', Scrip_name: 'A Takeover Ltd' }] } as any;
      }
      if (url.includes('Pubissues_GetBkbldgCatdem_ng')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            table2: [
              { SRNo: '1', col2: 'Qualified Institutional Buyers (QIBs)', col5: '142.65', Maxdt: '6/15/2026 4:59:06 PM' },
              { SRNo: '2', col2: 'Non Institutional Investors', col5: '210.54', Maxdt: '6/15/2026 4:59:06 PM' },
              { SRNo: '3', col2: 'Retail Individual Investors (RIIs)', col5: '207.38', Maxdt: '6/15/2026 4:59:06 PM' },
              { SRNo: '', col2: 'Total', col5: '191.98', Maxdt: '6/15/2026 4:59:06 PM' },
            ],
          }),
        } as any;
      }
      // detail endpoint
      return { ok: true, status: 200, json: async () => [DETAIL_ROW] } as any;
    });

    const res = await scrapeBSEViaAPI();
    expect(res.ipos.length).toBe(1); // the takeover (IR_flag!=IPO) is excluded
    expect(res.ipos[0].companyName).toBe('SUSAN ELECTRICALS INDIA LIMITED');
    expect(res.ipos[0].issueSize).toBeGreaterThan(0);
    expect(res.ipos[0].lotSize).toBe(1000);
    // Stage C: subscription captured for the genuine IPO (not the excluded takeover)
    expect(res.subscriptions.length).toBe(1);
    expect(res.subscriptions[0].totalSubscription).toBeCloseTo(191.98, 2);
  });
});

// Item 14 slice 1 — lock the BSE extractor's issue_size output to the
// independent nightly detection floor check (scripts/lib/detection-floor-checks.mjs).
// The "share count stored as issue_size rupees" class was fixed once on the
// BSE write path in Aug 2026 and RECURRED on a different write path in Sep
// 2026 (W-177). This does not fix a defect — the alignment currently holds —
// it locks it so the third recurrence (a future write path, or a drifting
// detection constant/registry doc) trips a red test instead of sailing
// through unnoticed. Item 1 is about to add more write paths that call
// computeBSEIssueSize-shaped math; this is the guard rail for all of them.

describe('item 14 slice 1 — BSE issue_size vs the independent floor check (recurrence guard)', () => {
  it('a genuine small SME issue clears the SME floor (no false positive)', () => {
    // Smallest plausible real SME IPO: SEBI's SME issue-size floor is Rs1 Cr;
    // real small SME issues on BSE SME run roughly Rs3-10 Cr. 12,00,000 shares
    // (12 lakh — a small but real SME lot count) at a Rs30 floor price gives
    // Rs3.6 Cr, comfortably a genuine SME issue and comfortably above the
    // Rs1,00,00,000 floor — the floor check must NOT flag it.
    const shares = 12_00_000;
    const priceFloor = 30;
    const issueSize = computeBSEIssueSize(shares, priceFloor);
    expect(issueSize).toBe(3_60_00_000); // Rs3.6 Cr
    const violation = checkIssueSizeSegmentFloor({ issueSize, segment: 'SME' });
    expect(violation).toBeNull();
  });

  it('a genuine small MAINBOARD issue clears the MAINBOARD floor (no false positive)', () => {
    // Smallest plausible real mainboard IPO: the floor is Rs10 Cr; real small
    // mainboard book-built issues run roughly Rs12-50 Cr at the low end.
    // 50,00,000 shares (50 lakh) at a Rs25 floor price gives Rs12.5 Cr —
    // a genuine small mainboard issue, just above the Rs10,00,00,000 floor.
    const shares = 50_00_000;
    const priceFloor = 25;
    const issueSize = computeBSEIssueSize(shares, priceFloor);
    expect(issueSize).toBe(12_50_00_000); // Rs12.5 Cr
    const violation = checkIssueSizeSegmentFloor({ issueSize, segment: 'MAINBOARD' });
    expect(violation).toBeNull();
  });

  it('a raw share count stored where rupees belong still trips the floor check for both segments', () => {
    // The actual defect class: computeBSEIssueSize NOT applied — the raw
    // share count (SUSAN ELECTRICALS' real 4,019,000 shares, from DETAIL_ROW
    // above) sitting directly in issue_size. Far below either floor.
    const rawShareCount = 4_019_000;
    expect(checkIssueSizeSegmentFloor({ issueSize: rawShareCount, segment: 'SME' })).not.toBeNull();
    expect(checkIssueSizeSegmentFloor({ issueSize: rawShareCount, segment: 'MAINBOARD' })).not.toBeNull();
  });

  it('the REAL mapper output (not a recomputed value) clears the floor check — the recurrence was in a caller, not the helper', () => {
    // W-177 recurred in a caller that failed to invoke computeBSEIssueSize —
    // the helper itself was never broken. Proving helper output alone (the
    // three tests above) would have missed that recurrence entirely. This
    // test feeds mapBSEToScrapedIPO's OWN returned issueSize straight into
    // the detector, so a future caller that drops/bypasses the conversion
    // trips this test even if computeBSEIssueSize stays perfectly correct.
    //
    // mapBSEToScrapedIPO deliberately leaves `segment` undefined (BSE's JSON
    // API can't tell SME from MAINBOARD — see the assertion a few tests up),
    // so there is no ipo.segment to read here. Susan Electricals' real lot
    // economics (Rs127 price x 1000-share market lot = Rs1,27,000/lot, far
    // above the ~Rs14-15k mainboard retail-lot norm) match a real SME issue,
    // so this asserts against the SME floor — the STRICTER of the two
    // (Rs1 Cr vs Rs10 Cr) — as the segment this fixture actually represents.
    const ipo = mapBSEToScrapedIPO(LIST_ROW, DETAIL_ROW);
    const violation = checkIssueSizeSegmentFloor({ issueSize: ipo.issueSize, segment: 'SME' });
    expect(violation).toBeNull();
  });

  it('the detection-checks registry prose agrees with the ISSUE_SIZE_FLOOR_RUPEES constants', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const { dirname, resolve } = await import('node:path');
    const here = dirname(fileURLToPath(import.meta.url));
    const registryPath = resolve(here, '../../../../docs/reviews/detection-checks/c_issue_size_floor.json');
    const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
    const prose: string = registry.failThreshold;

    const mainboardMatch = prose.match(/Rs([\d,]+)\s+for\s+MAINBOARD/);
    const smeMatch = prose.match(/Rs([\d,]+)\s+for\s+SME/);
    expect(mainboardMatch).not.toBeNull();
    expect(smeMatch).not.toBeNull();

    const proseMainboard = Number(mainboardMatch![1].replace(/,/g, ''));
    const proseSme = Number(smeMatch![1].replace(/,/g, ''));

    expect(proseMainboard).toBe(ISSUE_SIZE_FLOOR_RUPEES.MAINBOARD);
    expect(proseSme).toBe(ISSUE_SIZE_FLOOR_RUPEES.SME);
  });
});

describe('bse-api-scraper today derivation uses the IST day (#687 slice 2)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('classifies a row opening today-in-IST as OPEN, not UPCOMING, at 02:00 IST (still yesterday in UTC)', () => {
    // Mocked instant 2026-09-15T20:30:00Z = 2026-09-16T02:00:00+05:30 (02:00 IST, 16-Sep).
    // A naive `new Date().toISOString().split('T')[0]` reads this instant as
    // UTC day 2026-09-15 — one day BEHIND the real IST calendar day — so an
    // IPO opening 2026-09-16 wrongly classifies as UPCOMING instead of OPEN.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-15T20:30:00Z'));

    expect(istDateIso(new Date())).toBe('2026-09-16');

    const listRow: BSEListRow = {
      ...LIST_ROW,
      Start_Dt: '2026-09-16T00:00:00',
      End_Dt: '2026-09-18T00:00:00',
      Status: 'A',
    };
    const detailRow: BSEDetailRow = {
      ...DETAIL_ROW,
      Issue_Period: '16 Sep 2026 to 18 Sep 2026',
    };

    const ipo = mapBSEToScrapedIPO(listRow, detailRow);
    expect(ipo.status).toBe('OPEN');
    expect(ipo.openDate).toBe('2026-09-16');
  });

  it('invents no date when none can be parsed (2A.3, D25)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-15T20:30:00Z'));

    const detailRow: BSEDetailRow = {
      ...DETAIL_ROW,
      Issue_Period: 'garbage unparseable period',
    };
    const listRow: BSEListRow = {
      ...LIST_ROW,
      Start_Dt: 'not-a-date',
      End_Dt: 'not-a-date',
    };
    const ipo = mapBSEToScrapedIPO(listRow, detailRow);
    expect(ipo.openDate).toBeUndefined();
    expect(ipo.closeDate).toBeUndefined();
  });
});

/**
 * Item 14 (#728), measured on staging 2026-09-20: every zero-valued
 * `ipos.issue_size` in the table — 20 of 20 — is BSE-sourced. No other source
 * has ever written a zero. That is not coincidence: `computeBSEIssueSize`
 * returns the sentinel 0 when its inputs are missing or unparseable, and
 * `buildScrapedIPO` passed that 0 straight through as `issueSize`, so "BSE did
 * not tell us" was recorded as "BSE said zero".
 *
 * The two are not the same claim, and the difference is load-bearing: a 0
 * satisfies `z.number().nonnegative()`, outranks nothing, and reads downstream
 * as a known-tiny issue rather than an absent one. `issueSize` is already
 * `.optional()` in the validator, so `undefined` is the honest value and needs
 * no schema change.
 *
 * The sentinel itself stays — its own tests pin it and other callers read it —
 * but it stops at the boundary where a scraped record is built.
 */
describe('item 14 (#728) — an unknown BSE issue size is absent, not zero', () => {
  it('omits issueSize entirely when the share count is missing', () => {
    const mapped = mapBSEDetailToScrapedIPO({ ...DETAIL_ROW, Issue_Size_No_of_shares: '' });
    expect(mapped).not.toBeNull();
    expect(mapped!.issueSize).toBeUndefined();
  });

  it('rejects the whole row when the price band is unparseable (not our case to fix)', () => {
    // Worth pinning rather than assuming: an unparseable band makes the mapper
    // return null for the ENTIRE row, so that input never reaches issueSize at
    // all. The zero-sentinel path is reached only via a missing/zero SHARE
    // COUNT with a valid band. Asserted so a future change that starts
    // admitting band-less rows has to confront this case deliberately.
    expect(mapBSEDetailToScrapedIPO({ ...DETAIL_ROW, Price_Band: '' })).toBeNull();
  });

  it('still emits a real computed size when both inputs are present', () => {
    // The regression guard: the fix must not turn a GOOD value into undefined.
    // 4,019,000 shares x Rs120 floor = Rs48.228 Cr, the same number the
    // W-109 floor-price test above pins.
    const mapped = mapBSEDetailToScrapedIPO(DETAIL_ROW);
    expect(mapped!.issueSize).toBe(482280000);
  });

  it('omits issueSize on the list+detail path too, not only the detail-only one', () => {
    // Both mappers go through buildScrapedIPO; asserting only one would let a
    // future split reintroduce the zero on the other.
    const mapped = mapBSEToScrapedIPO(LIST_ROW, { ...DETAIL_ROW, Issue_Size_No_of_shares: '0' });
    expect(mapped.issueSize).toBeUndefined();
  });
});

describe('fixed-price issues stay on the BSE board (IR_flag FPO + Fixed Price)', () => {
  afterEach(() => vi.restoreAllMocks());
  const row = (IR_flag: string, IR_FLAG_FULL: string, name: string): BSEListRow => ({
    ...LIST_ROW, IR_flag, IR_FLAG_FULL, Scrip_name: name,
  });
  // Flags as captured live 2026-09-30 (scraper/tests/fixtures/documents/bse-ipo-homepage-sme-live-2026-09-30.json).
  const board = [
    row('IPO', 'Book Building', 'Book Built Ltd'),
    row('FPO', 'Fixed Price', 'SJP ULTRASONICS LIMITED'),
    row('OTB', 'Takeover', 'Takeover Ltd'),
    row('BuyBack', 'BuyBack', 'Buyback Ltd'),
    row('RI', 'RI', 'Rights Ltd'),
    row('DPI', 'Debt Issue', 'Debt Ltd'),
    row('ZCZP', 'ZCZP', 'Zero Coupon Ltd'),
    row('FPO', 'Book Building', 'Follow-on Ltd'),
  ];

  it('predicate: IPO and FPO+Fixed Price pass, every other flag is rejected', () => {
    expect(board.filter(isBseIpoBoardRow).map((r) => r.Scrip_name)).toEqual([
      'Book Built Ltd',
      'SJP ULTRASONICS LIMITED',
    ]);
  });

  it('fetchBSEBoard keeps the fixed-price row and still drops corporate actions', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(
      async () => ({ ok: true, status: 200, json: async () => ({ Table: board }) }) as any,
    );
    const rows = await fetchBSEBoard();
    expect(rows.map((r) => r.Scrip_name)).toEqual(['Book Built Ltd', 'SJP ULTRASONICS LIMITED']);
  });

  it('scrapeBSEViaAPI maps a fixed-price issue with min = max price', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: any) => {
      const url = String(input);
      if (url.includes('IPO_HomePageDetail')) {
        return { ok: true, status: 200, json: async () => board } as any;
      }
      if (url.includes('Pubissues_GetBkbldgCatdem_ng')) return { ok: true, status: 200, json: async () => ({}) } as any;
      return { ok: true, status: 200, json: async () => [{ ...DETAIL_ROW, Price_Band: '77.00' }] } as any;
    });
    const res = await scrapeBSEViaAPI();
    expect(res.ipos).toHaveLength(2);
    const fixed = res.ipos[1];
    expect(fixed.priceRangeMin).toBe(77);
    expect(fixed.priceRangeMax).toBe(77);
  });
});
