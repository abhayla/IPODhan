/**
 * Row E-anchor-scanned-reports: the mutual fund sub-table repeats the investors, and one of
 * them, "ITI MID CAP FUND", has no distinctive word. Page lines as anchor_report_text.py printed
 * them for https://nsearchives.nseindia.com/content/ipo/ANCHOR_TRANSLINE.zip on 26 Dec 2026.
 */
import { describe, expect, it } from 'vitest';
import { namesShareAWord, parseAnchorReport } from '../../../src/scrapers/anchor-report-parser';

const PAGES = [
  "allocation of 48,57,450 Equity Shares to Anchor Investors at Anchor Investor Allocation Price of  265/- per Equity\nOut of the total allocation of 48,57,450 Equity Shares to the Anchor Investors, 9,43,488 Equity Shares (i.e.,\n# 1 | ITI MID CAP FUND | 3,77,384 | 7.77% | 265 | 10,00,06,760\n# 2 | SAMSUNG INDIA SECURITIES MASTER INVESTMENT TRUST EQUITY | 4,33,944 | 8.93% | 265 | 11,49,95,160\n# 3 | SAMSUNG INDIA SMALL AND MID CAP FOCUS SECURITIES MASTER INVESTMENT TRUST(EQUITY) | 4,34,000 | 8.93% | 265 | 11,50,10,000\n# 4 | TAURUS MID CAP FUND | 1,50,976 | 3.11% | 265 | 4,00,08,640\n# 5 | TITCO LTD. TAURUS MUTUAL FUND TAURUS ETHICAL FUND | 4,15,128 | 8.55% | 265 | 11,00,08,920\n# 6 | ASHIKA GLOBAL FINANCE PRIVATE LIMITED | 2,15,666 | 4.44% | 265 | 5,71,51,490\n# 7 | TIGER STRATEGIES FUND -I | 3,77,384 | 7.77% | 265 | 10,00,06,760\n# 8 | VENUS INVESTMENTS VCC - VENUS STELLAR FUND | 7,54,768 | 15.54% | 265 | 20,00,13,520\n# 9 | LONGTHRIVE CAPITAL VCC - TRENDVIEW CAPITAL FUND | 5,66,048 | 11.65% | 265 | 15,00,02,720\n# 10 | LORDS MULTIGROWTH FUND | 5,66,048 | 11.65% | 265 | 15,00,02,720\n# 11 | ZETA GLOBAL FUNDS (OEIC) PCC LIMITED- ZETA SERIES B FUND PC | 3,77,384 | 7.77% | 265 | 10,00,06,760\n# 12 | VISIONARY VALUE FUND | 1,88,720 | 3.89% | 265 | 5,00,10,800\n#  |  | 48,57,450 | 100% |  | 1,28,72,24,250",
  "# 1 | ITI MID CAP FUND | 3,77,384 | 7.77% | 265 | 10,00,06,760\n# 2 | TAURUS MID CAP FUND | 1,50,976 | 3.11% | 265 | 4,00,08,640\n# 3 | TITCO LTD. TAURUS MUTUAL FUND TAURUS ETHICAL FUND | 4,15,128 | 8.55% | 265 | 11,00,08,920\n#  |  | 9,43,488 | 19.43% |  | 25,00,24,320"
];

describe('a sub-table that repeats an investor with a generic name', () => {
  it('ends the anchor portion at the main table', () => {
    const result = parseAnchorReport(PAGES);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rows).toHaveLength(12);
    expect(result.value.totalShares).toBe(4857450);
    expect(result.value.totalAmountRupees).toBe(1287224250);
    expect(result.value.mutualFundShares).toEqual([377384, 150976, 415128]);
  });

  it('matches the same generic name, never two different ones', () => {
    expect(namesShareAWord('ITI MID CAP FUND', 'ITI  MID CAPFUND')).toBe(true);
    expect(namesShareAWord('ITI MID CAP FUND', 'SBI MID CAP FUND')).toBe(false);
  });
});
