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
    expect(v.values).toEqual({
      totalSharesFloor: 2507200,
      totalSharesCap: 2507200,
      marketMakerShares: 126400,
      netWorth: { fiscalYear: 2026, old: 1642.29, new: 1636.55 },
      promoterHoldingPost: { old: 73.71, new: 73.65 },
    });
    expect([...v.unread]).toEqual(['sharesPostIssue']);
    expect([...v.topics]).toEqual(expect.arrayContaining(['offer_shares', 'net_worth', 'holding']));
    expect(v.topics.has('price') || v.topics.has('dates')).toBe(false);
  });

  it('InCred: reads the corrected table; the garbled total row is unread, not added up', () => {
    const v = readNotice(pages('incred'), { floor: 123, cap: 130 });
    expect(v.values).toEqual({
      freshSharesFloor: 61063501,
      freshSharesCap: 57770533,
      ofsShares: 57234563,
      sharesPostIssue: 728831535,
    });
    expect([...v.unread]).toEqual(['totalSharesFloor', 'totalSharesCap']);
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
  const oldRows = 'Market Maker Reservation Portion 1,20,000 Net Issue to Public 23,79,200 Total Issue 24,99,200';
  const newRows = 'Market Maker Reservation Portion 1,26,400 Net Issue to Public 23,80,800 Total Issue 25,07,200';

  it.each(['', ' Equity Shares'])('takes no count from an old and a new column side by side%s', (unit) => {
    const v = readNotice([
      `The allocation of Equity Shares shall be read as follows: Particulars Existing Revised Market Maker Reservation Portion 1,20,000${unit} 1,26,400${unit} Net Issue to Public 23,79,200${unit} 23,80,800${unit} Total Issue 24,99,200${unit} 25,07,200${unit}`,
    ]);
    expect(v.values.totalSharesCap).toBeUndefined();
    expect(v.values.marketMakerShares).toBeUndefined();
    expect([...v.unread]).toEqual(expect.arrayContaining(['totalSharesCap', 'marketMakerShares']));
  });

  it('takes no table of another company printed after our own correction sentence', () => {
    const company = { name: 'Apar Advertisers Limited', counts: { totalSharesCap: 2499200, marketMakerShares: 120000 } };
    const neighbour = 'Market Maker Reservation Portion 3,12,000 Net Issue to Public 59,28,709 Total Issue 62,40,709';
    const v = readNotice(
      [`APAR ADVERTISERS LIMITED The allocation of Equity Shares shall be read as ~~ GOLDEN LIMITED ${neighbour}`],
      undefined,
      company
    );
    expect(v.values.totalSharesCap).toBeUndefined();
    expect(v.values.marketMakerShares).toBeUndefined();
    expect(v.unread.has('totalSharesCap')).toBe(false);
    expect(v.unclearTable).toBe(true);
    const unnamed = readNotice([`The allocation of Equity Shares shall be read as follows: ${newRows}`], undefined, company);
    expect(unnamed.values.totalSharesCap).toBeUndefined();
    const ours = readNotice([`APAR ADVERTISERS LIMITED allocation of Equity Shares shall be read as follows: ${newRows}`], undefined, company);
    expect(ours.values.totalSharesCap).toBe(2507200);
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

  it('does not take the table that follows "instead of" as the corrected one', () => {
    const v = readNotice([`The allocation of Equity Shares: ${newRows} instead of ${oldRows}`]);
    expect(v.values.totalSharesCap).toBeUndefined();
    expect(v.values.marketMakerShares).toBeUndefined();
  });
  const cue = 'The allocation of Equity Shares shall be read as follows:';

  it('takes only the table after the correction sentence, not the disclosed one before it', () => {
    const v = readNotice([`as disclosed: ${oldRows} ${cue} ${newRows}`]);
    expect([v.values.totalSharesCap, v.values.marketMakerShares]).toEqual([2507200, 126400]);
  });

  it('old beside new after the sentence is unread', () => {
    const v = readNotice([`${cue} Existing ${oldRows} Revised ${newRows}`]);
    expect([v.values.totalSharesCap, v.values.marketMakerShares]).toEqual([undefined, undefined]);
    expect([...v.unread]).toEqual(expect.arrayContaining(['totalSharesCap', 'marketMakerShares']));
  });

  it('a neighbour\'s advertisement on another page gives nothing', () => {
    const v = readNotice([...pages('harit'), `ANOTHER COMPANY LIMITED ${newRows}`], { floor: 114, cap: 120 });
    expect(v.values).toEqual({});
    expect([...v.unread]).toEqual(['marketMakerShares']);
  });

  it('a date-only notice with a repeated, badly read table blanks nothing', () => {
    const v = readNotice([
      'The Issue closing date shall be read as December 20, 2026. Market Maker Reservation Portion 1,26,400 Total Issue 25,07,2',
    ]);
    expect(v.values).toEqual({});
    expect([...v.unread]).toEqual([]);
  });

  it('a cell printed twice with two counts that both pass the price check is not taken', () => {
    const twice = pages('incred').map((p) => p.replace('57.770,533 7.500.00', '57.770,533 7.500.00 57.770,633 7.500.00'));
    const v = readNotice(twice, { floor: 123, cap: 130 });
    expect(v.values.freshSharesCap).toBeUndefined();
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
