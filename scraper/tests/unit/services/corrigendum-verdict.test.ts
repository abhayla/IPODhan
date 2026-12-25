/**
 * The five notices of current IPOs plus Harit, as the production text recognition reads them
 * (RapidOCR / text layer, captured 24 Dec 2026 from the BSE and NSE correction zips).
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { combineVerdicts, OFFER_TOPICS, readNotice } from '../../../src/services/corrigendum-verdict';

const pages = (name: string): string[] =>
  JSON.parse(fs.readFileSync(new URL(`../../fixtures/corrigendum/${name}.json`, import.meta.url), 'utf8')).pages;

describe('readNotice on the real notices', () => {
  it('Apar: takes the named figures; the garbled post-issue count is unread', () => {
    const v = readNotice(pages('apar'), { floor: 71, cap: 75 });
    // The corrected share counts are awaited, never written from a table.
    expect(v.values).toEqual({
      netWorth: { fiscalYear: 2026, old: 1642.29, new: 1636.55 },
      promoterHoldingPost: { old: 73.71, new: 73.65 },
    });
    expect([...v.unread].sort()).toEqual(['marketMakerShares', 'sharesPostIssue', 'totalSharesCap', 'totalSharesFloor']);
    expect([...v.topics]).toEqual(expect.arrayContaining(['offer_shares', 'net_worth', 'holding']));
    expect(v.topics.has('price') || v.topics.has('dates')).toBe(false);
  });

  it('InCred: reads the corrected table; the garbled total row is unread, not added up', () => {
    const v = readNotice(pages('incred'), { floor: 123, cap: 130 });
    expect(v.values).toEqual({});
    expect([...v.unread].sort()).toEqual(
      ['freshSharesCap', 'freshSharesFloor', 'ofsShares', 'sharesPostIssue', 'totalSharesCap', 'totalSharesFloor']
    );
    // A count the filing already prints stands.
    const filed = readNotice(pages('incred'), { floor: 123, cap: 130 }, { name: 'InCred Holdings', counts: { ofsShares: 57234563 } });
    expect(filed.values).toEqual({ ofsShares: 57234563 });
  });

  it.each([[{ floor: null, cap: null }], [{ floor: 200, cap: 210 }]])('InCred: a price that proves no cell (%o) takes no number', (price) => {
    const v = readNotice(pages('incred'), price);
    expect(v.values).toEqual({});
    expect(v.topics.has('offer_shares')).toBe(true);
  });

  it('a one-digit misread in a cell is not taken', () => {
    const misread = pages('incred').map((p) => p.replace('57.770,533', '57.770,633'));
    const v = readNotice(misread, { floor: 123, cap: 130 });
    expect(v.values.freshSharesCap).toBeUndefined();
    expect(v.unread.has('freshSharesCap')).toBe(true);
  });

  it('Eco Fuel: share counts unchanged, so nothing is touched', () => {
    const v = readNotice(pages('ecofuel'), { floor: 102, cap: 108 });
    expect(v.readable).toBe(true);
    expect([...v.topics]).toEqual([]);
  });

  it.each(['fibe', 'fibe-b'])('Fibe (%s): only the bid rules', (name) => {
    expect([...readNotice(pages(name), { floor: 170, cap: 179 }).topics]).toEqual(['bid_rules']);
  });

  it('Shree Siddhivinayak: the category table only, no share figure of the offer', () => {
    const v = readNotice(pages('shree'), { floor: 130, cap: 142 });
    expect(v.topics.has('offer_shares')).toBe(false);
    expect(v.values).toEqual({});
  });

  it('Harit: only the market maker portion', () => {
    const v = readNotice(pages('harit'), { floor: 114, cap: 120 });
    expect([...v.topics]).toEqual(['market_maker']);
    expect(v.values).toEqual({});
  });

  it('a page that cannot be read holds the offer figures, not the company accounts', () => {
    const v = readNotice(['~~ 12 l1 ||']);
    expect(v.readable).toBe(false);
    expect([...v.topics].sort()).toEqual([...OFFER_TOPICS].sort());
    expect(v.topics.has('net_worth')).toBe(false);
  });

  it('a table that does not add up gives no number', () => {
    const v = readNotice(['The table shall be read as: Market Maker Reservation Portion 1,26,400 Net Issue to Public 23,80,800 Total Issue 25,70,200']);
    expect(v.values.totalSharesCap).toBeUndefined();
  });
});

describe('a table that is not certainly this notice\'s corrected table', () => {
  // The one layout seen for a count table (Apar, Financial Express 16 Dec 2026): sentence, heading, rows.
  const cue = 'The allocation of Equity Shares shall be read as follows: Categories No. of Equity Shares Percentage (%)';
  const rows = (mm: string, net: string, total: string, pct: string) =>
    `Market Maker Reservation Portion ${mm} ${pct}% of the Total issue Net Issue to Public ${net} 25.02 % of the post issue capital Total Issue ${total} Cu-off date`;
  const oldRows = rows('1,20,000', '23,79,200', '24,99,200', '4.80');
  const newRows = rows('1,26,400', '23,80,800', '25,07,200', '5.04');
  const nothing = (v: ReturnType<typeof readNotice>) => {
    expect(v.values.totalSharesCap).toBeUndefined();
    expect(v.values.marketMakerShares).toBeUndefined();
    expect(v.values.freshSharesCap).toBeUndefined();
    expect([...v.unread]).toEqual([]);
  };

  it('reads the known layout', () => {
    const v = readNotice([`as disclosed: ${oldRows} ${cue} ${newRows}`]);
    expect(v.values.totalSharesCap).toBeUndefined();
    expect([...v.unread]).toEqual(expect.arrayContaining(['totalSharesCap', 'marketMakerShares']));
  });

  it.each(['', ' Equity Shares', ' Equity Shares of Rs 10 each', ' 5%', ' Nos.', ' lakhs', ' Upto'])(
    'changes nothing for an old and a new column side by side%s',
    (unit) => {
      const two = (a: string, b: string) => `${a}${unit} ${b}${unit}`;
      const v = readNotice([
        `${cue} Existing Revised Market Maker Reservation Portion ${two('1,20,000', '1,26,400')} Net Issue to Public ${two('23,79,200', '23,80,800')} Total Issue ${two('24,99,200', '25,07,200')}`,
      ]);
      nothing(v);
      expect(v.unclearTable).toBe(true);
    }
  );

  it.each([
    ['old beside new, each with its percentage', `${cue} Market Maker Reservation Portion 1,20,000 4.80% of the Total issue 1,26,400 5.04% of the Total issue Total Issue 24,99,200 25,07,200`],
    ['new table in place of the old one', `${cue} ${newRows} in place of the following: ${oldRows}`],
    ['rows that do not add up', `${cue} ${rows('1,26,400', '23,80,800', '25,70,200', '4.92')}`],
    ['a percentage that does not tie', `${cue} ${rows('1,26,400', '23,80,800', '25,07,200', '4.04')}`],
    ['no column heading', `The allocation of Equity Shares shall be read as follows: ${newRows}`],
    ['another sentence', `The table shall be read as: ${newRows}`],
    ['the table after "instead of"', `The allocation of Equity Shares: ${newRows} instead of ${oldRows}`],
    ['a date-only notice with a repeated table', `The Issue closing date shall be read as December 20, 2026. ${newRows}`],
  ])('changes nothing: %s', (_name, page) => nothing(readNotice([page])));

  it('takes no table of another company printed after our own correction sentence', () => {
    const company = { name: 'Apar Advertisers Limited', counts: { totalSharesCap: 2499200, marketMakerShares: 120000 } };
    const neighbour = rows('3,12,000', '59,28,709', '62,40,709', '5.00');
    nothing(readNotice([`APAR ADVERTISERS LIMITED ${cue} GOLDEN LIMITED ${neighbour}`], undefined, company));
    nothing(readNotice([`${cue} ${newRows}`], undefined, company));
    nothing(readNotice([`APAR ADVERTISERS LIMITED ${cue} ${newRows}`], undefined, { ...company, counts: {} }));
    const ours = readNotice([`APAR ADVERTISERS LIMITED ${cue} ${newRows}`], undefined, company);
    expect(ours.unread.has('totalSharesCap')).toBe(true);
  });

  it('awaits the Harit cell only for a page naming the company, with a filed figure to compare', () => {
    const company = { name: 'Harit Proteins Limited', counts: { marketMakerShares: 292800 } };
    const read = (c: typeof company | { name: string; counts: Record<string, never> }) =>
      [...readNotice(pages('harit'), { floor: 114, cap: 120 }, c).unread];
    expect(read(company)).toEqual(['marketMakerShares']);
    expect(read({ ...company, name: 'Zyxwvu Limited' })).toEqual([]);
    expect(read({ ...company, counts: {} })).toEqual([]);
  });

  it.each([
    'shall be read as 5.04% of the Issue instead of 5.06%',
    'shall be read as 1,26,400 Equity Shares',
  ])('blanks no market maker count for a sentence unlike Harit\'s: %s', (text) => {
    const company = { name: 'Harit Proteins Limited', counts: { marketMakerShares: 120000 } };
    nothing(readNotice([`HARIT PROTEINS LIMITED Market Maker Reservation Portion ${text}`], undefined, company));
  });

  it.each(['1,636.55 1,500.12', '1,636.55, 1,500.12 and 1,400.10', '1,636.55 3 .45', '9,636.55'])(
    'takes no net worth pair when a figure is glued on or far off: %s',
    (after) => {
      const v = readNotice([`Net Worth as at 31 March 2026 is 1,642.29 shall be read as ${after}`]);
      expect(v.values.netWorth).toBeUndefined();
    }
  );

  it('changes nothing when a floor and cap row carries words or a third count', () => {
    for (const put of ['57.770,533 Nos. 7.500.00', '57.770,533 7.500.00 57.770,633 7.500.00']) {
      const changed = pages('incred').map((p) => p.replace('57.770,533 7.500.00', put));
      expect(changed).not.toEqual(pages('incred'));
      nothing(readNotice(changed, { floor: 123, cap: 130 }));
    }
  });

  describe('a notice with no date of its own', () => {
    const notice = (total: number) => ({
      readable: true, topics: new Set(['offer_shares' as const]), values: { totalSharesCap: total }, unread: new Set<'totalSharesCap'>(),
    });

    it('is older than a dated one stored after it', () => {
      const v = combineVerdicts([notice(1), notice(2)], ['2026-12-20', null], [null, '2026-12-18']);
      expect(v.values.totalSharesCap).toBe(1);
      expect(v.unread.size).toBe(0);
    });

    it('leaves a figure awaited when the order is unknown and the two differ', () => {
      const v = combineVerdicts([notice(1), notice(2)], ['2026-12-17', null], [null, '2026-12-18']);
      expect(v.values.totalSharesCap).toBeUndefined();
      expect([...v.unread]).toEqual(['totalSharesCap']);
    });

    it('keeps a figure the two agree on', () => {
      expect(combineVerdicts([notice(1), notice(1)], ['2026-12-17', null], [null, '2026-12-18']).values.totalSharesCap).toBe(1);
    });
  });

  it('a neighbour\'s advertisement on another page gives nothing', () => {
    const v = readNotice([...pages('harit'), `ANOTHER COMPANY LIMITED ${newRows}`], { floor: 114, cap: 120 });
    expect(v.values).toEqual({});
    expect([...v.unread]).toEqual(['marketMakerShares']);
  });

  it('a date-only notice with a badly read table blanks nothing', () => {
    const v = readNotice([
      'The Issue closing date shall be read as December 20, 2026. Market Maker Reservation Portion 1,26,400 Total Issue 25,07,2',
    ]);
    expect(v.values).toEqual({});
    expect([...v.unread]).toEqual([]);
  });

  it.each(['95,17,200', '95,17,700', '95,18,200'])('the one-column post-issue count %s is awaited, never taken', (count) => {
    const v = readNotice([`${cue} ${newRows} Post Issue Number of Shares ${count} 26.34% of the post issue`]);
    expect(v.values.sharesPostIssue).toBeUndefined();
    expect(v.unread.has('sharesPostIssue')).toBe(true);
  });
});

describe('combineVerdicts', () => {
  const none = new Set<never>();
  it('the later notice wins field by field', () => {
    const first = { readable: true, topics: new Set(['market_maker'] as const), values: { marketMakerShares: 1, ofsShares: 9 }, unread: none };
    const later = { readable: true, topics: new Set(['holding'] as const), values: { marketMakerShares: 2 }, unread: none };
    const out = combineVerdicts([first, later]);
    expect(out.values).toEqual({ marketMakerShares: 2, ofsShares: 9 });
    expect([...out.topics]).toEqual(['market_maker', 'holding']);
  });
});

describe('a later notice that cannot prove a figure', () => {
  it('cancels the earlier value instead of leaving it standing', () => {
    const later = readNotice(['~~ 12 l1 ||']);
    const out = combineVerdicts([readNotice(pages('apar'), { floor: 71, cap: 75 }), later]);
    expect(out.values.totalSharesCap).toBeUndefined();
    expect(out.values.marketMakerShares).toBeUndefined();
    expect(out.values.netWorth?.new).toBe(1636.55);
  });

  it('"should be read in conjunction with" is not a correction', () => {
    expect(readNotice(['This should be read in conjunction with the Red Herring Prospectus.']).readable).toBe(false);
  });
});
