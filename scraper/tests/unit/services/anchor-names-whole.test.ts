/**
 * E-anchor-names-cut: an anchor investor's name is shown whole, or left blank with a reason; never a fragment or
 * a mix of two rows. The inputs are the reader's page texts of real NSE anchor letters
 * (`tests/fixtures/anchor/ruled/*.pages.json`, produced by `scripts/test_anchor_names_whole.py`).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { listRowKey } from '@ipodhan/shared/services/admin-list-hold';
import { parseAnchorReport } from '../../../src/scrapers/anchor-report-parser.js';
import { isCutName, persistAnchorReport } from '../../../src/services/anchor-persister.js';

const FIXTURES = join(__dirname, '../../fixtures/anchor/ruled');

function read(letter: string) {
  const parsed = parseAnchorReport(JSON.parse(readFileSync(join(FIXTURES, `${letter}.pages.json`), 'utf8')));
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.value.rows;
}

type Investor = { name: string; type: string; shares: number; amount: number; percentOfIssue: number; nameWhole?: boolean };

const asInvestors = (letter: string): Investor[] =>
  read(letter).map((row) => ({
    name: row.name,
    type: 'Unknown',
    shares: row.shares,
    amount: row.amountRupees / 1e7,
    percentOfIssue: row.percentOfAnchorPortion,
    ...(row.nameFromCell ? { nameWhole: true } : {}),
  }));

async function persist(investorList: Investor[], stored: Array<Partial<Investor>> | null) {
  const shares = investorList.reduce((s, r) => s + r.shares, 0);
  const amount = investorList.reduce((s, r) => s + r.amount, 0);
  const write = vi.fn(async () => 'row');
  const summary = await persistAnchorReport('11111111-1111-1111-1111-111111111111', { companyName: 'Test', apply: true }, {
    scrapeAnchorReport: async () => ({
      bidDate: new Date('2026-12-10T00:00:00Z'),
      totalSharesOffered: shares,
      totalAmountRaised: amount,
      anchorInvestorsCount: investorList.length,
      lockIn50PercentDate: null,
      lockInRemainingDate: null,
      printedTotalShares: shares,
      printedTotalAmountRaised: amount,
      printedCount: null,
      percentageCheckPassed: true,
      sharesTimesPriceCheckPassed: true,
      rowErrors: 0,
      investorList,
    }),
    anchorInvestorRepository: { findByIPOId: async () => (stored ? { investorList: stored } : null) },
    ipoRepository: { findById: async () => ({ companyName: 'Test' }) },
    persist: write as never,
  });
  const written = (write.mock.calls[0] as unknown as [unknown, string, { investorList: Investor[] }] | undefined)?.[2].investorList;
  return { summary, written: written! };
}

describe('names read from the ruled cells of real letters', () => {
  it.each([
    ['carlsberg-india', 98],
    ['social-worth', 31],
    ['milestone-gears', 25],
    ['swara-baby', 13],
    ['travelstack', 18],
    ['atomberg', 53],
    ['kanohar', 42],
    ['tempsens', 29],
    ['rentomojo', 41],
  ])('%s: all %i rows are whole and written as printed', async (letter, rows) => {
    const investors = asInvestors(letter);
    expect(investors).toHaveLength(rows);
    expect(investors.every((r) => r.nameWhole && !isCutName(r.name))).toBe(true);
    const { written, summary } = await persist(investors, null);
    expect(summary.refusedReason).toBeNull();
    expect(written.map((r) => r.name)).toEqual(investors.map((r) => r.name));
    expect(written.every((r) => !('nameWhole' in r))).toBe(true);
  });

  it('replaces the cut names stored today on the same rows', async () => {
    const investors = asInvestors('social-worth');
    const stored = investors.map((r) => ({ name: r.name, type: r.type, shares: r.shares }));
    stored[1].name = 'WHITEOAK CAPITAL BANKING & FINANCIAL';
    stored[2].name = 'SERVICES FUND WHITEOAK CAPITAL MID CAP FUND';
    const { written } = await persist(investors, stored);
    expect(written[1].name).toBe('WHITEOAK CAPITAL BANKING & FINANCIAL SERVICES FUND');
    expect(written[2].name).toBe('WHITEOAK CAPITAL MID CAP FUND');
  });
});

describe('the admin list editor', () => {
  it('tells two rows without a name apart by their shares', () => {
    const key = (shares: number) => listRowKey('anchor_investors', { name: '', shares });
    expect(key(100)).not.toBe(key(200));
  });
});

describe('a name not read from its own cell', () => {
  const unproven = () => asInvestors('swara-baby').map(({ nameWhole: _whole, ...r }) => r);
  const storedAs = (list: Investor[]) => list.map((r) => ({ name: r.name, type: r.type, shares: r.shares }));

  it('never replaces a stored name', async () => {
    const read = unproven();
    const stored = storedAs(read);
    read[2].name = 'EQUITY SAVINGS FUND';
    const { written } = await persist(read, stored);
    expect(written[2].name).toBe(stored[2].name);
  });

  it('replaces a stored name that is visibly cut', async () => {
    const read = unproven();
    const stored = storedAs(read);
    stored[2].name = 'EDELWIESS TRUSTEESHIP CO LTD A/C-';
    const { written } = await persist(read, stored);
    expect(written[2].name).toBe(read[2].name);
  });

  it('is left blank when it is visibly cut, and the row keeps its figures', async () => {
    const read = unproven();
    read[2].name = 'PUBLIC SECTOR PENSION INVESTMENT BOARD -';
    const { written, summary } = await persist(read, null);
    expect(written).toHaveLength(13);
    expect(written[2]).toEqual({ ...read[2], name: '' });
    expect(summary.skippedBlankNames).toBe(1);
  });

  it.each([
    'PUBLIC SECTOR PENSION INVESTMENT BOARD -',
    'EDELWIESS TRUSTEESHIP CO LTD A/C',
    'BAJAJ FINSERV LARGE &',
    'AXIS MAX LIFE INSURANCE LIMITED A/C ULGF00217/04/06GRATBALANC104 {',
    '- ALLSPRING GLOBAL INVESTMENTS, LLC',
    'INTEGRATED CORE STRATEGIES (ASIA',
  ])('%s is cut', (name) => expect(isCutName(name)).toBe(true));

  it.each([
    'SANSHI FUND-I',
    'NIPPON INDIA EQUITY OPPORTUNITIES AIF - SCHEME 9',
    'INTEGRATED CORE STRATEGIES (ASIA) PTE. LTD.',
    'INVESCO INDIA FUND, INC',
    '360 ONE FLEXICAP FUND',
    'INDUSIND GENERAL INSURANCE CO. LTD.',
  ])('%s is not cut', (name) => expect(isCutName(name)).toBe(false));
});
