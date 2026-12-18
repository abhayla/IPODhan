/**
 * Unit tests for chittorgarh-scraper.ts
 *
 * The scraper was rewritten 2025-10-17 from HTML/Cheerio table parsing to
 * API-based data fetching (see the header comment in
 * src/scrapers/chittorgarh-scraper.ts). These tests mock
 * `retryWithExponentialBackoff` to resolve a `ChittorgarhAPIResponse`-shaped
 * object (the JSON the Chittorgarh report API actually returns), not a
 * Cheerio `$` — the old HTML-table mocks in this file were stale and, since
 * `scrapeChittorgarhIPOs` never touched `apiData.reportTableData` on a
 * Cheerio object, most of them were accidentally "passing" on an empty
 * result rather than exercising the real parsing path.
 *
 * GMP: OD-172 (SEBI PR No. 76/2026) retired GMP collection. The scraped row
 * carries no GMP key at all, and the Chittorgarh row schema has none either,
 * so `validateChittorgarhIPOData` strips any GMP key a future change might add.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { scrapeChittorgarhIPOs, parseListingInfo, determineStatus } from '../../../src/scrapers/chittorgarh-scraper.js';
import { validateChittorgarhIPOData } from '../../../src/utils/validators.js';
import * as scraperUtils from '../../../src/utils/scraper-utils.js';

/** Build one Chittorgarh API record with sane defaults, override as needed. */
function apiRecord(overrides: Record<string, string> = {}) {
  return {
    'Company': '<a href="/ipo/abc-company/1/">ABC Company Limited</a>',
    'Opening Date': 'Tue, Oct 07, 2025',
    'Closing Date': 'Thu, Oct 09, 2025',
    'Listing Date': '',
    'Issue Price (Rs.)': '250.00 to 260.00',
    'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '1000.00',
    'Listing at': 'BSE, NSE',
    'Left Lead Manager': '<a href="https://www.chittorgarh.com/report/ipo-lead-manager-review/99/all/9/" title="XYZ Capital Ltd. Lead Manager Review">XYZ Capital</a>',
    '~Issue_Open_Date': '2025-10-07T00:00:00.000Z',
    '~IssueCloseDate': '2025-10-09T00:00:00.000Z',
    '~ListingDate': '',
    ...overrides,
  };
}

function mockApiResponse(reportTableData: unknown[]) {
  vi.spyOn(scraperUtils, 'retryWithExponentialBackoff').mockResolvedValue({
    msg: 1,
    sSearchWhere: '',
    reportTableData,
  });
}

describe('chittorgarh-scraper', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('scrapeChittorgarhIPOs', () => {
    it('should successfully parse IPO data from a mock API response', async () => {
      mockApiResponse([apiRecord()]);

      const result = await scrapeChittorgarhIPOs();

      expect(result.ipos).toHaveLength(1);
      expect(result.ipos[0].companyName).toBe('ABC Company Limited');
      expect(result.ipos[0].issueSize).toBe(10000000000); // 1000 Cr
      expect(result.ipos[0].priceRangeMin).toBe(250);
      expect(result.ipos[0].priceRangeMax).toBe(260);
      expect(result.ipos[0].openDate).toBe('2025-10-07');
      expect(result.ipos[0].closeDate).toBe('2025-10-09');
      expect(result.ipos[0].listingExchange).toBe('BOTH');
      expect(result.ipos[0].segment).toBe('MAINBOARD');
      expect(result.ipos[0].offeringType).toBe('IPO');
      expect(result.ipos[0].leadManagers).toBeUndefined(); // MAINBOARD: the manifest does not rank CHITTORGARH for lead managers
      expect(result.ipos[0].dataSource).toBe('CHITTORGARH');
      expect(result.errors).toHaveLength(0);
    });

    it('OD-172: a scraped row carries no GMP key, and validation strips one if present', async () => {
      mockApiResponse([apiRecord()]);

      const result = await scrapeChittorgarhIPOs();

      expect(result.ipos).toHaveLength(1);
      expect(Object.keys(result.ipos[0]).filter((k) => /gmp/i.test(k))).toEqual([]);

      const validated = validateChittorgarhIPOData({ ...result.ipos[0], gmp: 120, gmpPercentage: 15, gmpUpdatedAt: '2026-12-01' });
      expect(validated.success).toBe(true);
      expect(Object.keys(validated.data!).filter((k) => /gmp/i.test(k))).toEqual([]);
      // Not vacuous: the row's real fields survive validation.
      expect(validated.data!.companyName).toBe(result.ipos[0].companyName);
    });

    it('should handle an empty report table', async () => {
      mockApiResponse([]);

      const result = await scrapeChittorgarhIPOs();

      expect(result.ipos).toHaveLength(0);
      expect(result.errors).toContain('No IPO data found');
    });

    it('should surface an API-level error without throwing', async () => {
      vi.spyOn(scraperUtils, 'retryWithExponentialBackoff').mockResolvedValue({
        msg: 0,
        sSearchWhere: '',
        reportTableData: undefined as any,
        error: 'Invalid report parameters',
      } as any);

      const result = await scrapeChittorgarhIPOs();

      expect(result.ipos).toHaveLength(0);
      expect(result.errors).toContain('Chittorgarh API error: Invalid report parameters');
    });

    it('should skip a record with a missing company name', async () => {
      mockApiResponse([
        apiRecord({ 'Company': '' }),
        apiRecord({ 'Company': '<a href="/ipo/complete-company/2/">Complete Company</a>' }),
      ]);

      const result = await scrapeChittorgarhIPOs();

      // Only the record with a company name should be parsed
      expect(result.ipos).toHaveLength(1);
      expect(result.ipos[0].companyName).toBe('Complete Company');
    });

    it('should skip a record with a missing open date', async () => {
      mockApiResponse([
        apiRecord({ 'Opening Date': '', '~Issue_Open_Date': '' }),
      ]);

      const result = await scrapeChittorgarhIPOs();

      expect(result.ipos).toHaveLength(0);
    });

    it('should determine status as OPEN for a currently-trading IPO', async () => {
      const today = new Date();
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);
      const iso = (d: Date) => d.toISOString();

      mockApiResponse([
        apiRecord({
          'Company': '<a href="/ipo/live-ipo/3/">Live IPO</a>',
          '~Issue_Open_Date': iso(yesterday),
          '~IssueCloseDate': iso(tomorrow),
        }),
      ]);

      const result = await scrapeChittorgarhIPOs();

      expect(result.ipos).toHaveLength(1);
      expect(result.ipos[0].status).toBe('OPEN');
    });

    // A46-W6 (supersedes W-116b round 1): a website listing date is tentative and never decides a status;
    // a missing close date reads OPEN once the open date has arrived, UPCOMING before it.
    it('A46-W6: a missing closeDate with a past website listingDate is OPEN (open date arrived), never CLOSED or LISTED', async () => {
      const pastListing = new Date();
      pastListing.setDate(pastListing.getDate() - 30);

      mockApiResponse([
        apiRecord({
          'Company': '<a href="/ipo/listed-no-close/4/">Listed No Close IPO</a>',
          'Closing Date': '',
          '~IssueCloseDate': '',
          'Listing Date': 'past',
          '~ListingDate': pastListing.toISOString(),
        }),
      ]);

      const result = await scrapeChittorgarhIPOs();

      expect(result.ipos).toHaveLength(1);
      expect(result.ipos[0].closeDate).toBeUndefined();
      expect(result.ipos[0].status).toBe('OPEN');
    });

    it('A46-W6: a missing closeDate with a future open date is UPCOMING', async () => {
      const future = new Date();
      future.setDate(future.getDate() + 10);
      mockApiResponse([
        apiRecord({ 'Company': '<a href="/ipo/future-no-close/5/">Future No Close IPO</a>', 'Closing Date': '', '~IssueCloseDate': '', '~Issue_Open_Date': future.toISOString() }),
      ]);
      const result = await scrapeChittorgarhIPOs();
      expect(result.ipos).toHaveLength(1);
      expect(result.ipos[0].status).toBe('UPCOMING');
    });

    it('A46-W6: a missing closeDate and no listing date with a past open date is OPEN', async () => {
      const past = new Date();
      past.setDate(past.getDate() - 2);
      mockApiResponse([
        apiRecord({ 'Company': '<a href="/ipo/open-no-close/6/">Open No Close IPO</a>', 'Closing Date': '', '~IssueCloseDate': '', '~Issue_Open_Date': past.toISOString() }),
      ]);
      const result = await scrapeChittorgarhIPOs();
      expect(result.ipos).toHaveLength(1);
      expect(result.ipos[0].status).toBe('OPEN');
    });

    it('should identify SME segment when "Listing at" mentions SME', async () => {
      mockApiResponse([
        apiRecord({
          'Company': '<a href="/ipo/sme-company/4/">SME Company</a>',
          'Listing at': 'NSE SME',
        }),
      ]);

      const result = await scrapeChittorgarhIPOs();

      expect(result.ipos).toHaveLength(1);
      expect(result.ipos[0].segment).toBe('SME');
      expect(result.ipos[0].listingExchange).toBe('NSE');
    });

    it('should detect a business trust (InvIT) and null out the segment (T-287F2)', async () => {
      mockApiResponse([
        apiRecord({
          'Company': '<a href="/ipo/example-invit/5/">Example InvIT</a>',
        }),
      ]);

      const result = await scrapeChittorgarhIPOs();

      expect(result.ipos).toHaveLength(1);
      expect(result.ipos[0].segment).toBeNull();
      expect(result.ipos[0].offeringType).toBe('INVITS');
    });

    it('should handle scraping errors gracefully', async () => {
      vi.spyOn(scraperUtils, 'retryWithExponentialBackoff').mockRejectedValue(
        new Error('Network timeout')
      );

      const result = await scrapeChittorgarhIPOs();

      expect(result.ipos).toHaveLength(0);
      expect(result.errors).toContain('Scraper error: Network timeout');
    });

    it('should skip a record that throws while parsing but keep the others', async () => {
      mockApiResponse([
        apiRecord({ 'Company': '<a href="/ipo/valid-company/6/">Valid Company</a>' }),
        // A truthy-but-non-string Company value passes extractTextFromAnchor()'s
        // `if (!html) return ''` guard but then throws on `html.replace` (not a
        // function on a number) - exercising the per-record try/catch in
        // scrapeChittorgarhIPOs, unlike an empty/falsy Company which is just
        // silently skipped (see the "missing company name" test above).
        apiRecord({ 'Company': 12345 as any }),
      ]);

      const result = await scrapeChittorgarhIPOs();

      expect(result.ipos).toHaveLength(1);
      expect(result.ipos[0].companyName).toBe('Valid Company');
      expect(result.errors.length).toBeGreaterThan(0);
    });

    // W-116b: this used to default closeDate to openDate + 3 days and emit
    // the guess as if it were scraped (same class as W-116's Moneycontrol
    // fabricated open/close dates). A source must never emit a value it did
    // not read - omit closeDate instead so a higher-priority source
    // (DRHP/NSE/BSE) can fill it via field-priority-matrix.
    it('never fabricates a close date from open date + 3 days when Closing Date is missing', async () => {
      mockApiResponse([
        apiRecord({
          'Company': '<a href="/ipo/single-date-ipo/7/">Single Date IPO</a>',
          'Closing Date': '',
          '~IssueCloseDate': '',
        }),
      ]);

      const result = await scrapeChittorgarhIPOs();

      expect(result.ipos).toHaveLength(1);
      expect(result.ipos[0].openDate).toBe('2025-10-07');
      expect(result.ipos[0].closeDate).toBeUndefined();
    });

    it('keeps a genuine close date when the source actually provides one', async () => {
      mockApiResponse([apiRecord()]);

      const result = await scrapeChittorgarhIPOs();

      expect(result.ipos).toHaveLength(1);
      expect(result.ipos[0].openDate).toBeTruthy();
      expect(result.ipos[0].closeDate).toBe('2025-10-09');
    });
  });
});

describe('item 2 slice 3a — parseListingInfo yields unknown when "Listing at" does not say', () => {
  it('blank "Listing at" yields unknown segment and unknown exchange, never MAINBOARD/BOTH', () => {
    const info = parseListingInfo('');
    expect(info.segment).toBeNull();
    expect(info.exchange).toBeUndefined();
  });

  it('whitespace-only "Listing at" yields unknown', () => {
    const info = parseListingInfo('   ');
    expect(info.segment).toBeNull();
    expect(info.exchange).toBeUndefined();
  });

  it('"NSE SME" still yields SME (positive signal preserved)', () => {
    const info = parseListingInfo('NSE SME');
    expect(info.segment).toBe('SME');
  });

  it('a populated "Listing at" naming a real board without SME is a positive MAINBOARD signal', () => {
    const info = parseListingInfo('BSE, NSE');
    expect(info.segment).toBe('MAINBOARD');
    expect(info.exchange).toBe('BOTH');
  });

  it('a full scrape with a blank "Listing at" cell writes a null segment, not MAINBOARD', async () => {
    mockApiResponse([apiRecord({ 'Listing at': '' })]);
    const result = await scrapeChittorgarhIPOs();
    expect(result.ipos).toHaveLength(1);
    expect(result.ipos[0].segment).toBeNull();
  });

  it('junk/unrecognised "Listing at" text (no NSE/BSE word) yields unknown segment and exchange, never MAINBOARD/BOTH', () => {
    const info = parseListingInfo('Not Applicable');
    expect(info.segment).toBeNull();
    expect(info.exchange).toBeUndefined();
  });

  it('"Emerge" (NSE\'s SME platform name) without the literal word NSE still yields unknown under the positive-signal rule', () => {
    const info = parseListingInfo('Emerge');
    expect(info.segment).toBeNull();
    expect(info.exchange).toBeUndefined();
  });
});

describe('item 2 slice 3a round 3 — Emerge is an SME signal, board match is word-bounded', () => {
  it('"NSE Emerge Platform" yields SME segment on the NSE exchange (Emerge is NSE\'s SME platform)', () => {
    const info = parseListingInfo('NSE Emerge Platform');
    expect(info.segment).toBe('SME');
    expect(info.exchange).toBe('NSE');
  });

  it('bare "Emerge" (no NSE/BSE word) still yields unknown -- no board named at all', () => {
    const info = parseListingInfo('Emerge');
    expect(info.segment).toBeNull();
    expect(info.exchange).toBeUndefined();
  });

  it('"BSE SME" still yields SME on BSE', () => {
    const info = parseListingInfo('BSE SME');
    expect(info.segment).toBe('SME');
    expect(info.exchange).toBe('BSE');
  });

  it('"NSE, BSE" still yields MAINBOARD/BOTH', () => {
    const info = parseListingInfo('NSE, BSE');
    expect(info.segment).toBe('MAINBOARD');
    expect(info.exchange).toBe('BOTH');
  });

  it('"Nonsense" (unanchored substring match on NSE) yields unknown, not a false MAINBOARD/NSE', () => {
    const info = parseListingInfo('Nonsense');
    expect(info.segment).toBeNull();
    expect(info.exchange).toBeUndefined();
  });

  it('"Absent" (unanchored substring match on BSE) yields unknown, not a false MAINBOARD/BSE', () => {
    const info = parseListingInfo('Absent');
    expect(info.segment).toBeNull();
    expect(info.exchange).toBeUndefined();
  });
});

// E-status-closeday (15 Dec 2026): the date ladder compared `new Date()` with UTC midnight of the date string, so an
// IPO read CLOSED from 05:30 IST on its own close day (three live IPOs on 15 Dec 2026 14:03 IST). The close day is
// still OPEN until the IST day changes. Instants are given in UTC; the IST day is what decides.
describe('E-status-closeday: determineStatus compares IST days, not UTC midnight', () => {
  const OPEN = '2026-12-11';
  const CLOSE = '2026-12-15';
  const at = (iso: string) => new Date(iso);

  it.each([
    ['00:00 IST on the close day (18:30Z the day before)', '2026-12-14T18:30:00Z', 'OPEN'],
    ['05:30 IST on the close day (00:00Z, the old flip)', '2026-12-15T00:00:00Z', 'OPEN'],
    ['14:03 IST on the close day (the real prod write)', '2026-12-15T08:33:00Z', 'OPEN'],
    ['23:59 IST on the close day (18:29Z)', '2026-12-15T18:29:59Z', 'OPEN'],
    ['00:00 IST the day after the close day (18:30Z)', '2026-12-15T18:30:00Z', 'CLOSED'],
    ['23:59 IST the day before the open day', '2026-12-10T18:29:59Z', 'UPCOMING'],
    ['00:00 IST on the open day', '2026-12-10T18:30:00Z', 'OPEN'],
  ])('with a close date: %s reads %s', (_label, iso, expected) => {
    expect(determineStatus(OPEN, CLOSE, '', at(iso))).toBe(expected);
  });

  it('with no close date: UPCOMING before the open day, OPEN from 00:00 IST on it (not from 05:30 IST)', () => {
    expect(determineStatus(OPEN, undefined, '', at('2026-12-10T18:29:59Z'))).toBe('UPCOMING');
    expect(determineStatus(OPEN, undefined, '', at('2026-12-10T18:30:00Z'))).toBe('OPEN');
  });

  it('with no open date: UPCOMING at every instant', () => {
    expect(determineStatus('', CLOSE, '', at('2026-12-15T08:33:00Z'))).toBe('UPCOMING');
  });

  it('scrape level: a row closing today is OPEN at 14:03 IST on its close day', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(at('2026-12-15T08:33:00Z'));
      mockApiResponse([
        apiRecord({ '~Issue_Open_Date': '2026-12-11T00:00:00.000Z', '~IssueCloseDate': '2026-12-15T00:00:00.000Z' }),
      ]);
      const result = await scrapeChittorgarhIPOs();
      expect(result.ipos[0].closeDate).toBe('2026-12-15');
      expect(result.ipos[0].status).toBe('OPEN');
    } finally {
      vi.useRealTimers();
    }
  });
});
