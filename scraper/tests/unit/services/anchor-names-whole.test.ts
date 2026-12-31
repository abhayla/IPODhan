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
import { foreignTextTest, isCutName, isLowConfidenceName, persistAnchorReport } from '../../../src/services/anchor-persister.js';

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

async function persist(investorList: Investor[], stored: Array<Partial<Investor>> | null, companyName = 'Test') {
  const shares = investorList.reduce((s, r) => s + r.shares, 0);
  const amount = investorList.reduce((s, r) => s + r.amount, 0);
  const write = vi.fn(async () => 'row');
  const summary = await persistAnchorReport('11111111-1111-1111-1111-111111111111', { companyName, apply: true }, {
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
    'SINGAPORE) PTE-ODI)',
    'ASIA PTE-ODI)',
    'MORGAN STANLEY ASIA (SINGAPORE) PTE)',
  ])('%s is cut', (name) => expect(isCutName(name)).toBe(true));

  it.each([
    'SANSHI FUND-I',
    'NIPPON INDIA EQUITY OPPORTUNITIES AIF - SCHEME 9',
    'INTEGRATED CORE STRATEGIES (ASIA) PTE. LTD.',
    'INVESCO INDIA FUND, INC',
    '360 ONE FLEXICAP FUND',
    'INDUSIND GENERAL INSURANCE CO. LTD.',
    // Sagar Defence row 53: the letter prints a closing bracket after the ODI suffix that nothing opens.
    'MORGAN STANLEY ASIA (SINGAPORE) PTE-ODI)',
    'MORGAN STANLEY ASIA (SINGAPORE) PTE - ODI )',
  ])('%s is not cut', (name) => expect(isCutName(name)).toBe(false));
});

describe('a name holding other text is never saved', () => {
  const LETTERS = ['carlsberg-india', 'social-worth', 'milestone-gears', 'swara-baby', 'travelstack', 'atomberg', 'kanohar', 'tempsens', 'rentomojo'];

  it.each(LETTERS)('%s: no name holds its own row figures or page footer text', (letter) => {
    const investors = asInvestors(letter);
    const unusable = foreignTextTest(investors, 'Swara Baby Products Limited');
    for (const [i, row] of read(letter).entries()) {
      const figures = row.name.replace(/(\d),(?=\d)/g, '$1');
      expect(figures, row.name).not.toContain(String(row.shares));
      expect(row.name).not.toContain(`${row.percentOfAnchorPortion}%`);
      expect(row.name).not.toMatch(/^\d{1,3}\.\s/);
      expect(unusable(investors[i].name, investors[i]), row.name).toBe(false);
    }
  });

  it('reads Swara Baby row 8 as the investor, not the row and the company footer', () => {
    expect(asInvestors('swara-baby')[7].name).toBe(
      'NATIXIS INTERNATIONAL FUNDS (LUX) I - FIM GLOBAL EMERGING MARKETS EQUITY FUND'
    );
  });

  const bad: Array<[string, (shares: number) => string]> = [
    ['the row figures', (shares) => `ALPHA FUND ${shares.toLocaleString('en-US')} 10.42% 111.00`],
    ['the issuer name', () => 'ALPHA FUND Test Industries Ltd.'],
    ['a footer line', () => 'ALPHA FUND Contact No.: +91 72923 52000'],
    ['far more text than its neighbours', () => `ALPHA ${'FUND '.repeat(40)}SCHEME`],
  ];

  it.each(bad)('keeps the stored name when the read one holds %s', async (_what, make) => {
    const investors = asInvestors('swara-baby');
    const stored = investors.map((r) => ({ name: r.name, type: r.type, shares: r.shares }));
    investors[7] = { ...investors[7], name: make(investors[7].shares), nameWhole: true };
    const { written } = await persist(investors, stored, 'Test Industries Limited');
    expect(written[7].name).toBe(stored[7].name);
  });

  it.each(bad)('writes a blank, not the text, when nothing is stored and the read name holds %s', async (_what, make) => {
    const investors = asInvestors('swara-baby');
    investors[7] = { ...investors[7], name: make(investors[7].shares), nameWhole: true };
    const { written, summary } = await persist(investors, null, 'Test Industries Limited');
    expect(written[7].name).toBe('');
    expect(summary.skippedBlankNames).toBe(1);
  });
});

describe('a letter read where a name cannot be proven whole (a scan without verified ruled tables)', () => {
  const cut = () =>
    asInvestors('swara-baby').map(({ nameWhole: _whole, ...r }) => ({ ...r, name: 'FUND', nameUnproven: true }));

  it('keeps the figures and leaves every name blank, replacing the wrong stored list', async () => {
    const read = cut();
    const stored = read.map((r) => ({ name: 'BANDHAN MID CAP FUND EDELWEISS TRUSTEESHIP CO LTD', type: r.type, shares: r.shares }));
    const { written, summary } = await persist(read, stored);
    expect(summary.refusedReason).toBeNull();
    expect(written.map((r) => r.name)).toEqual(read.map(() => ''));
    expect(written.map((r) => r.shares)).toEqual(read.map((r) => r.shares));
    expect(written.some((r) => 'nameUnproven' in r)).toBe(false);
  });

  it('blanks only the unproven row of a letter otherwise read from its cells', async () => {
    const read = asInvestors('swara-baby') as Array<Investor & { nameUnproven?: boolean }>;
    read[0] = { ...read[0], nameWhole: false, nameUnproven: true };
    const { written } = await persist(read, null);
    expect(written[0].name).toBe('');
    expect(written[1].name).toBe(read[1].name);
  });
});

describe('a name that starts with a bracket', () => {
  // The words before the bracket are missing, so it is blank however it was read; the row keeps its figures.
  it.each([
    ['its own ruled cell', { nameWhole: true }],
    ["a scan's verified grid", { nameFromGrid: true }],
  ])('is written blank when read from %s', async (_route, mark) => {
    const read = asInvestors('swara-baby').map((r, i) =>
      i === 0 ? { ...r, nameWhole: undefined, ...mark, name: '(SINGAPORE) PTE-ODI )' } : r
    );
    const { written, summary } = await persist(read, null);
    expect(summary.refusedReason).toBeNull();
    expect(written[0]).toMatchObject({ name: '', shares: read[0].shares, amount: read[0].amount });
    expect(written.slice(1).map((r) => r.name)).toEqual(read.slice(1).map((r) => r.name));
  });
});

describe('a name read from a verified ruled grid of a scan', () => {
  it('replaces the stored name, and a name ending in "Account" is whole', async () => {
    const names = ['Carnelian Private Growth and Innovation Fund 2 Investment Account', 'Carnelian Private Growth and Innovation Fund Investment Account', 'Nuvama Crossover Opportunities Fund Series IIIB Collection Account'];
    const read = asInvestors('swara-baby').slice(0, 3).map(({ nameWhole: _whole, ...r }, i) => ({ ...r, name: names[i], nameFromGrid: true }));
    const stored = read.map((r) => ({ name: 'CARNELIAN', type: r.type, shares: r.shares }));
    const { written, summary } = await persist(read, stored);
    expect(summary.refusedReason).toBeNull();
    expect(written.map((r) => r.name)).toEqual(names);
    expect(written.some((r) => 'nameFromGrid' in r)).toBe(false);
  });

  it('saves a name the letter prints with a stray bracket after its ODI suffix', async () => {
    const name = 'MORGAN STANLEY ASIA (SINGAPORE) PTE-ODI)';
    const read = asInvestors('swara-baby').slice(0, 1).map(({ nameWhole: _whole, ...r }) => ({ ...r, name, nameFromGrid: true }));
    const { written } = await persist(read, [{ name, type: 'Unknown', shares: read[0].shares }]);
    expect(written.map((r) => r.name)).toEqual([name]);
  });

  it('still treats a really cut ending as cut', () => {
    for (const name of ['Axis Mutual Fund Trustee Limited A/C', 'Quant Small Cap Fund SERIES', 'Bandhan Mutual Fund -', 'HDFC Trustee Company Limited A/C HDFC Flexi Cap Fund and']) {
      expect(isCutName(name) || isLowConfidenceName(name)).toBe(true);
    }
    expect(isLowConfidenceName('Carnelian Private Growth and Innovation Fund Investment Account')).toBe(false);
  });
});

describe('a finished scan read that could not confirm a name (W7, W8)', () => {
  const grid = () => asInvestors('swara-baby').map(({ nameWhole: _whole, ...r }) => ({ ...r, nameFromGrid: true }));

  it('blanks a grid row read with no name instead of keeping a joined stored name', async () => {
    const stored = grid().map((r) => ({ name: r.name, type: r.type, shares: r.shares }));
    stored[0].name = 'BANDHAN MID CAP FUND EDELWEISS TRUSTEESHIP CO LTD';
    const read = grid();
    read[0] = { ...read[0], name: '' };
    const { written, summary } = await persist(read, stored);
    expect(summary.refusedReason).toBeNull();
    expect(written[0].name).toBe('');
    expect(written[1].name).toBe(read[1].name);
  });

  it('still refuses a letter whose other names read badly when one row is unproven', async () => {
    const read = asInvestors('swara-baby') as Array<Investor & { nameUnproven?: boolean }>;
    const stored = read.map((r) => ({ name: r.name, type: r.type, shares: r.shares + 1 }));
    for (let i = 0; i < 3; i += 1) read[i] = { ...read[i], name: 'Axis Mutual Fund Trustee Limited A/C', nameWhole: false };
    read[4] = { ...read[4], nameWhole: false, nameUnproven: true };
    const { written, summary } = await persist(read, stored);
    expect(summary.refusedKind).toBe('blank_names');
    expect(written).toBeUndefined();
  });
});
