/**
 * Unit tests for chittorgarh-rights-debt-adapter.ts
 * Tests: NCD API integration fix, pagination, error handling, data transformation
 * Story: 11.6 - Fix Chittorgarh NCD API Integration
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  fetchRightsIssuesFromChittorgarh,
  fetchDebtIssuesFromChittorgarh,
} from '../../../src/scrapers/chittorgarh-rights-debt-adapter.js';

// Mock global fetch
global.fetch = vi.fn();

describe('chittorgarh-rights-debt-adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Report 82 is read for two calendar years from January to March; these cases
    // assert the single-year call pattern, so the date is pinned (Date only).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-15T06:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('year boundary (report 82 is keyed by calendar year)', () => {
    const ncd = (name: string) => ({
      Company: `<a href="/ipo/x/1/">${name}</a>`,
      'Opening Date': 'Mon, Dec 21, 2026',
      'Closing Date': 'Wed, Dec 30, 2026',
      'Issue Price (Rs.)': '1000.00',
      'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '100.00',
    });

    it('in January reads the new year and the previous year, each paged on its own', async () => {
      vi.setSystemTime(new Date('2027-01-05T06:00:00Z'));
      (global.fetch as any)
        .mockResolvedValueOnce({ ok: true, json: async () => ({ msg: 1, reportTableData: [] }) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ msg: 1, reportTableData: [ncd('Alpha Finance NCD')] }) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ msg: 1, reportTableData: [] }) });

      const results = await fetchDebtIssuesFromChittorgarh();

      const urls = (global.fetch as any).mock.calls.map((c: any[]) => String(c[0]));
      expect(urls).toHaveLength(3);
      expect(urls[0]).toContain('/82/1/10/2027/2027-28/');
      expect(urls[1]).toContain('/82/1/10/2026/2026-27/');
      expect(results.map(r => r.companyName)).toEqual(['Alpha Finance NCD']);
    });

    it('keeps one row when both years carry the same issue', async () => {
      vi.setSystemTime(new Date('2027-01-05T06:00:00Z'));
      (global.fetch as any)
        .mockResolvedValueOnce({ ok: true, json: async () => ({ msg: 1, reportTableData: [ncd('Alpha Finance NCD')] }) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ msg: 1, reportTableData: [ncd('Alpha Finance NCD')] }) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ msg: 1, reportTableData: [] }) });
      expect(await fetchDebtIssuesFromChittorgarh()).toHaveLength(1);
    });

    it('walks a past year 5 rows at a time until a page brings nothing new', async () => {
      vi.setSystemTime(new Date('2027-01-05T06:00:00Z'));
      const page = (names: string[]) => ({ ok: true, json: async () => ({ msg: 1, reportTableData: names.map(ncd) }) });
      (global.fetch as any)
        .mockResolvedValueOnce(page([])) // 2027
        .mockResolvedValueOnce(page(['A NCD', 'B NCD', 'C NCD', 'D NCD', 'E NCD'])) // 2026 page 1
        .mockResolvedValueOnce(page(['F NCD'])) // 2026 page 2
        .mockResolvedValueOnce(page(['F NCD'])); // the endpoint repeats its last page

      const results = await fetchDebtIssuesFromChittorgarh();

      expect(results.map(r => r.companyName)).toEqual(['A NCD', 'B NCD', 'C NCD', 'D NCD', 'E NCD', 'F NCD']);
      const urls = (global.fetch as any).mock.calls.map((c: any[]) => String(c[0]));
      expect(urls.map((u: string) => u.match(/\/82\/(\d+)\/10\/(\d{4})\//)!.slice(1).join(':'))).toEqual(['1:2027', '1:2026', '2:2026', '3:2026']);
    });

    it('in October reads one year only', async () => {
      (global.fetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ msg: 1, reportTableData: [] }) });
      await fetchDebtIssuesFromChittorgarh();
      expect((global.fetch as any).mock.calls).toHaveLength(1);
      expect(String((global.fetch as any).mock.calls[0][0])).toContain('/2026/2026-27/');
    });
  });

  describe('fetchDebtIssuesFromChittorgarh - Story 11.6 NCD API Fix', () => {
    it('should successfully fetch NCD data using "all" category with pagination', async () => {
      // Mock API responses for pagination (2 pages)
      const mockPage1Response = {
        msg: 1,
        sSearchWhere: '',
        reportTableData: [
          {
            Company: '<a href="/ipo/smc-global-ncd/1/">SMC Global Securities NCD</a>',
            'Opening Date': 'Mon, Oct 07, 2025',
            'Closing Date': 'Thu, Oct 09, 2025',
            'Listing Date': '',
            'Issue Price (Rs.)': '1000.00',
            'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '150.00',
            'Listing at': 'BSE, NSE',
            'Left Lead Manager': '<a href="https://www.chittorgarh.com/report/ipo-lead-manager-review/99/all/1/" title="ABC Capital Ltd. Lead Manager Review">ABC Capital</a>',
            '~Issue_Open_Date': '2025-10-07T00:00:00.000Z',
            '~IssueCloseDate': '2025-10-09T00:00:00.000Z',
            'Minimum Application': '10 Shares (Rs. 10,000)',
            'Face Value (Rs.)': '1000.00',
            Registrar: '<a href="/registrar/1/">Link Intime</a>',
          },
          // 9 more non-NCD records to simulate pagination
          ...Array(9).fill({
            Company: '<a href="/ipo/test-ipo/1/">Test Mainboard IPO</a>',
            'Opening Date': 'Mon, Oct 07, 2025',
            'Closing Date': 'Thu, Oct 09, 2025',
            'Issue Price (Rs.)': '100.00',
            'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '50.00',
            'Listing at': 'BSE, NSE',
            'Left Lead Manager': '',
            '~Issue_Open_Date': '2025-10-07T00:00:00.000Z',
            '~IssueCloseDate': '2025-10-09T00:00:00.000Z',
            'Minimum Application': '100 Shares',
            'Face Value (Rs.)': '10.00',
            Registrar: '',
          }),
        ],
      };

      const mockPage2Response = {
        msg: 1,
        sSearchWhere: '',
        reportTableData: [
          {
            Company: '<a href="/ipo/indel-money-bond/2/">Indel Money Limited Bond</a>',
            'Opening Date': 'Wed, Oct 15, 2025',
            'Closing Date': 'Fri, Oct 17, 2025',
            'Issue Price (Rs.)': '1000.00',
            'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '100.00',
            'Listing at': 'BSE',
            'Left Lead Manager': '<a href="https://www.chittorgarh.com/report/ipo-lead-manager-review/99/all/2/" title="XYZ Investments Ltd. Lead Manager Review">XYZ Investments</a>',
            '~Issue_Open_Date': '2025-10-15T00:00:00.000Z',
            '~IssueCloseDate': '2025-10-17T00:00:00.000Z',
            'Minimum Application': '1 Shares (Rs. 1,000)',
            'Face Value (Rs.)': '1000.00',
            Registrar: '<a href="/registrar/2/">Karvy</a>',
          },
        ],
      };

      // Setup fetch mock
      (global.fetch as any)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockPage1Response,
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockPage2Response,
        });

      const results = await fetchDebtIssuesFromChittorgarh();

      // Should have filtered 2 NCD/Bond records from the responses
      expect(results).toHaveLength(2);
      expect(results[0].companyName).toBe('SMC Global Securities NCD');
      expect(results[0].category).toBe('NCD');
      expect(results[0].dataSource).toBe('CHITTORGARH');
      expect(results[0].issueSize).toBe(1500000000); // 150 Cr
      expect(results[1].companyName).toBe('Indel Money Limited Bond');

      // Verify API was called with correct parameters
      expect(global.fetch).toHaveBeenCalledTimes(2);

      // Check first call (page 1)
      const firstCall = (global.fetch as any).mock.calls[0][0];
      expect(firstCall).toContain('/cloud/report/data-read/82/1/10/'); // perPage=10
      expect(firstCall).toContain('/all/0'); // category=all
      expect(firstCall).toContain('v=20-47'); // updated version

      // Check second call (page 2)
      const secondCall = (global.fetch as any).mock.calls[1][0];
      expect(secondCall).toContain('/82/2/10/'); // page 2
    });

    it('should handle "Invalid API Call2025-100-01" error and return empty array', async () => {
      const mockErrorResponse = {
        msg: -1,
        error: 'Invalid API Call2025-100-01',
      };

      (global.fetch as any).mockResolvedValueOnce({
        ok: true,
        json: async () => mockErrorResponse,
      });

      const results = await fetchDebtIssuesFromChittorgarh();

      expect(results).toHaveLength(0);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('should handle "No params data found" error gracefully', async () => {
      const mockErrorResponse = {
        msg: -1,
        error: 'No params data found.',
      };

      (global.fetch as any).mockResolvedValueOnce({
        ok: true,
        json: async () => mockErrorResponse,
      });

      const results = await fetchDebtIssuesFromChittorgarh();

      expect(results).toHaveLength(0);
    });

    it('should stop pagination after 50 pages (safety limit)', async () => {
      const mockResponse = {
        msg: 1,
        sSearchWhere: '',
        reportTableData: Array(10).fill({
          Company: '<a href="/ipo/test/1/">Test NCD</a>',
          'Opening Date': 'Mon, Oct 07, 2025',
          'Closing Date': 'Thu, Oct 09, 2025',
          'Issue Price (Rs.)': '1000.00',
          'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '100.00',
          'Listing at': 'BSE',
          'Left Lead Manager': '',
          '~Issue_Open_Date': '2025-10-07T00:00:00.000Z',
          '~IssueCloseDate': '2025-10-09T00:00:00.000Z',
          'Minimum Application': '1 Shares',
          'Face Value (Rs.)': '1000.00',
          Registrar: '',
        }),
      };

      // Mock infinite pagination (always returns 10 records)
      (global.fetch as any).mockResolvedValue({
        ok: true,
        json: async () => mockResponse,
      });

      const results = await fetchDebtIssuesFromChittorgarh();

      // Should stop after 50 pages
      expect(global.fetch).toHaveBeenCalledTimes(50);
      expect(results.length).toBeLessThanOrEqual(500); // 50 pages * 10 records/page
    });

    it('should filter out non-NCD records', async () => {
      const mockResponse = {
        msg: 1,
        sSearchWhere: '',
        reportTableData: [
          {
            Company: '<a href="/ipo/ncd-company/1/">Company NCD</a>',
            'Opening Date': 'Mon, Oct 07, 2025',
            'Closing Date': 'Thu, Oct 09, 2025',
            'Issue Price (Rs.)': '1000.00',
            'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '100.00',
            'Listing at': 'BSE',
            'Left Lead Manager': '',
            '~Issue_Open_Date': '2025-10-07T00:00:00.000Z',
            '~IssueCloseDate': '2025-10-09T00:00:00.000Z',
            'Minimum Application': '1 Shares',
            'Face Value (Rs.)': '1000.00',
            Registrar: '',
          },
          {
            Company: '<a href="/ipo/regular-ipo/2/">Regular Mainboard IPO</a>',
            'Opening Date': 'Mon, Oct 07, 2025',
            'Closing Date': 'Thu, Oct 09, 2025',
            'Issue Price (Rs.)': '100.00',
            'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '50.00',
            'Listing at': 'BSE, NSE',
            'Left Lead Manager': '',
            '~Issue_Open_Date': '2025-10-07T00:00:00.000Z',
            '~IssueCloseDate': '2025-10-09T00:00:00.000Z',
            'Minimum Application': '100 Shares',
            'Face Value (Rs.)': '10.00',
            Registrar: '',
          },
          {
            Company: '<a href="/ipo/bond-issue/3/">Corporate Bond Issue</a>',
            'Opening Date': 'Mon, Oct 07, 2025',
            'Closing Date': 'Thu, Oct 09, 2025',
            'Issue Price (Rs.)': '1000.00',
            'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '200.00',
            'Listing at': 'BSE',
            'Left Lead Manager': '',
            '~Issue_Open_Date': '2025-10-07T00:00:00.000Z',
            '~IssueCloseDate': '2025-10-09T00:00:00.000Z',
            'Minimum Application': '5 Shares',
            'Face Value (Rs.)': '1000.00',
            Registrar: '',
          },
        ],
      };

      (global.fetch as any).mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      });

      const results = await fetchDebtIssuesFromChittorgarh();

      // Should only include NCD and Bond records (2 out of 3)
      expect(results).toHaveLength(2);
      expect(results[0].companyName).toBe('Company NCD');
      expect(results[1].companyName).toBe('Corporate Bond Issue');
    });

    // W-116b: this adapter used to default closeDate to openDate + 3 days
    // when the source's own close-date column was empty, and emit the guess
    // as if it were scraped (same class as W-116's Moneycontrol fabricated
    // open/close dates). A source must never emit a value it did not read.
    it('never fabricates a close date from open date + 3 days when Closing Date is empty', async () => {
      const mockResponse = {
        msg: 1,
        sSearchWhere: '',
        reportTableData: [
          {
            Company: '<a href="/ipo/ncd-no-close/1/">NCD No Close Date</a>',
            'Opening Date': 'Mon, Oct 07, 2025',
            'Closing Date': '',
            'Issue Price (Rs.)': '1000.00',
            'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '100.00',
            'Listing at': 'BSE',
            'Left Lead Manager': '',
            '~Issue_Open_Date': '2025-10-07T00:00:00.000Z',
            '~IssueCloseDate': '',
            'Minimum Application': '1 Shares',
            'Face Value (Rs.)': '1000.00',
            Registrar: '',
          },
        ],
      };

      (global.fetch as any).mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      });

      const results = await fetchDebtIssuesFromChittorgarh();

      expect(results).toHaveLength(1);
      expect(results[0].openDate).toBeTruthy();
      expect(results[0].closeDate).toBeUndefined();
    });

    it('keeps a genuine close date when the source actually provides one', async () => {
      const mockResponse = {
        msg: 1,
        sSearchWhere: '',
        reportTableData: [
          {
            Company: '<a href="/ipo/ncd-with-close/1/">NCD With Close Date</a>',
            'Opening Date': 'Mon, Oct 07, 2025',
            'Closing Date': 'Thu, Oct 09, 2025',
            'Issue Price (Rs.)': '1000.00',
            'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '100.00',
            'Listing at': 'BSE',
            'Left Lead Manager': '',
            '~Issue_Open_Date': '2025-10-07T00:00:00.000Z',
            '~IssueCloseDate': '2025-10-09T00:00:00.000Z',
            'Minimum Application': '1 Shares',
            'Face Value (Rs.)': '1000.00',
            Registrar: '',
          },
        ],
      };

      (global.fetch as any).mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      });

      const results = await fetchDebtIssuesFromChittorgarh();

      expect(results).toHaveLength(1);
      expect(results[0].openDate).toBe('2025-10-07');
      expect(results[0].closeDate).toBe('2025-10-09');
    });

    it('should handle network errors gracefully', async () => {
      // T-309: retryWithExponentialBackoff's 1s/2s/4s backoff delays are real
      // setTimeout calls — without fake timers this test burns ~7s of real
      // wall-clock per run (14s total across both retry tests, T-305 round-6
      // P3 finding). Fake timers make the retries resolve instantly while
      // still exercising the same retry-count/backoff logic.
      // The suite pins Date only; drop that clock first or vitest keeps setTimeout real.
      vi.useRealTimers();
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-10-15T06:00:00Z'));
      try {
        (global.fetch as any).mockRejectedValue(new Error('Network timeout'));

        const promise = fetchDebtIssuesFromChittorgarh();
        await vi.runAllTimersAsync();
        const results = await promise;

        expect(results).toHaveLength(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('should handle HTTP errors gracefully', async () => {
      // The suite pins Date only; drop that clock first or vitest keeps setTimeout real.
      vi.useRealTimers();
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-10-15T06:00:00Z'));
      try {
        (global.fetch as any).mockResolvedValue({
          ok: false,
          status: 500,
          statusText: 'Internal Server Error',
        });

        const promise = fetchDebtIssuesFromChittorgarh();
        await vi.runAllTimersAsync();
        const results = await promise;

        expect(results).toHaveLength(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('fetchRightsIssuesFromChittorgarh - Regression Tests', () => {
    it('should still fetch REIT data with updated parameters', async () => {
      const mockReitResponse = {
        msg: 1,
        sSearchWhere: '',
        reportTableData: [
          {
            Company: '<a href="/ipo/test-reit/1/">Test REIT IPO</a>',
            'Opening Date': 'Mon, Oct 07, 2025',
            'Closing Date': 'Thu, Oct 09, 2025',
            'Issue Price (Rs.)': '500.00',
            'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '1000.00',
            'Listing at': 'BSE, NSE',
            'Left Lead Manager': '<a href="https://www.chittorgarh.com/report/ipo-lead-manager-review/99/all/1/" title="ABC Capital Ltd. Lead Manager Review">ABC Capital</a>',
            '~Issue_Open_Date': '2025-10-07T00:00:00.000Z',
            '~IssueCloseDate': '2025-10-09T00:00:00.000Z',
            'Minimum Application': '20 Shares (Rs. 10,000)',
            'Face Value (Rs.)': '100.00',
            Registrar: '<a href="/registrar/1/">Link Intime</a>',
          },
        ],
      };

      const mockInvitResponse = {
        msg: 1,
        sSearchWhere: '',
        reportTableData: [],
      };

      (global.fetch as any)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockReitResponse,
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockInvitResponse,
        });

      const results = await fetchRightsIssuesFromChittorgarh();

      expect(results).toHaveLength(1);
      expect(results[0].companyName).toBe('Test REIT IPO');
      expect(results[0].category).toBe('RIGHTS');

      // Verify API calls used correct parameters
      const firstCall = (global.fetch as any).mock.calls[0][0];
      expect(firstCall).toContain('/10/'); // perPage=10 (not 100)
      expect(firstCall).toContain('v=20-47'); // updated version
      expect(firstCall).toContain('/reit/0'); // category=reit
    });

    it('should fetch both REIT and InvIT data', async () => {
      const mockReitResponse = {
        msg: 1,
        sSearchWhere: '',
        reportTableData: [
          {
            Company: '<a href="/ipo/reit-1/1/">REIT Issue 1</a>',
            'Opening Date': 'Mon, Oct 07, 2025',
            'Closing Date': 'Thu, Oct 09, 2025',
            'Issue Price (Rs.)': '500.00',
            'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '1000.00',
            'Listing at': 'BSE, NSE',
            'Left Lead Manager': '',
            '~Issue_Open_Date': '2025-10-07T00:00:00.000Z',
            '~IssueCloseDate': '2025-10-09T00:00:00.000Z',
            'Minimum Application': '20 Shares',
            'Face Value (Rs.)': '100.00',
            Registrar: '',
          },
        ],
      };

      const mockInvitResponse = {
        msg: 1,
        sSearchWhere: '',
        reportTableData: [
          {
            Company: '<a href="/ipo/invit-1/2/">InvIT Issue 1</a>',
            'Opening Date': 'Wed, Oct 15, 2025',
            'Closing Date': 'Fri, Oct 17, 2025',
            'Issue Price (Rs.)': '600.00',
            'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)': '800.00',
            'Listing at': 'BSE, NSE',
            'Left Lead Manager': '',
            '~Issue_Open_Date': '2025-10-15T00:00:00.000Z',
            '~IssueCloseDate': '2025-10-17T00:00:00.000Z',
            'Minimum Application': '10 Shares',
            'Face Value (Rs.)': '100.00',
            Registrar: '',
          },
        ],
      };

      (global.fetch as any)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockReitResponse,
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => mockInvitResponse,
        });

      const results = await fetchRightsIssuesFromChittorgarh();

      expect(results).toHaveLength(2);
      expect(results[0].companyName).toBe('REIT Issue 1');
      expect(results[1].companyName).toBe('InvIT Issue 1');
      expect(results[0].category).toBe('RIGHTS');
      expect(results[1].category).toBe('RIGHTS');
    });
  });

  describe('API URL Construction', () => {
    it('should construct URL with correct parameters', async () => {
      const mockResponse = {
        msg: 1,
        sSearchWhere: '',
        reportTableData: [],
      };

      (global.fetch as any).mockResolvedValue({
        ok: true,
        json: async () => mockResponse,
      });

      await fetchDebtIssuesFromChittorgarh();

      const url = (global.fetch as any).mock.calls[0][0];

      // Verify URL structure. The year/year-range segments are derived from
      // the CURRENT calendar year at call time (see the adapter's
      // CURRENT_YEAR/YEAR_RANGE constants) - a hardcoded year goes stale
      // every January, which is exactly how this assertion broke.
      const currentYear = new Date().getFullYear();
      const yearRange = `${currentYear}-${(currentYear + 1) % 100}`; // mirrors YEAR_RANGE in the adapter
      expect(url).toContain('webnodejs.chittorgarh.com/cloud/report/data-read');
      expect(url).toContain('/82/'); // Report ID
      expect(url).toContain('/1/'); // Page number
      expect(url).toContain('/10/'); // perPage limit (not 100)
      expect(url).toContain(`/${currentYear}/`); // Current year
      expect(url).toContain(`/${yearRange}/`); // Year range
      expect(url).toContain('/all/0'); // Category=all (not ncd)
      expect(url).toContain('v=20-47'); // Updated version parameter
    });
  });
});
