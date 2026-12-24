/**
 * The five notices of current IPOs plus Harit, as the production text recognition reads them
 * (RapidOCR / text layer, captured 24 Dec 2026 from the BSE and NSE correction zips).
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { combineVerdicts, OFFER_TOPICS, readNotice, readSplit, reservationPassage } from '../../../src/services/corrigendum-verdict';

const pages = (name: string): string[] =>
  JSON.parse(fs.readFileSync(new URL(`../../fixtures/corrigendum/${name}.json`, import.meta.url), 'utf8')).pages;

/** The reservation limits have their own block below; these cases are about the other figures. */
const figures = ({ values: { supersededPct: _s, allocationPct: _a, ...rest } }: ReturnType<typeof readNotice>) => rest;
const topics = (v: ReturnType<typeof readNotice>) => [...v.topics].filter((t) => t !== 'reservation_split');

describe('readNotice on the real notices', () => {
  it('Apar: reads the corrected offer, QIB, net worth and holding', () => {
    const v = readNotice(pages('apar'), { floor: 71, cap: 75 });
    expect(figures(v)).toEqual({
      totalShares: 2507200,
      marketMakerShares: 126400,
      qibShares: 1185600,
      netWorth: { fiscalYear: 2026, old: 1642.29, new: 1636.55 },
      promoterHoldingPost: { old: 73.71, new: 73.65 },
    });
    expect([...v.topics]).toEqual(expect.arrayContaining(['offer_shares', 'net_worth', 'holding']));
    expect(v.topics.has('price') || v.topics.has('dates')).toBe(false);
  });

  it('InCred: proves both slots by shares x price = amount', () => {
    const v = readNotice(pages('incred'), { floor: 123, cap: 130 });
    expect(figures(v)).toEqual({
      freshSharesFloor: 61063501,
      freshSharesCap: 57770533,
      ofsShares: 57234563,
      totalSharesFloor: 118298064,
      totalSharesCap: 115005096,
    });
  });

  it('InCred: without the price band nothing is proven, so no number is taken', () => {
    const v = readNotice(pages('incred'));
    expect(figures(v)).toEqual({});
    expect(v.topics.has('offer_shares')).toBe(true);
  });

  it('InCred: a wrong price proves nothing', () => {
    expect(figures(readNotice(pages('incred'), { floor: 200, cap: 210 }))).toEqual({});
  });

  it('Eco Fuel: share counts unchanged, only the reservation split changes', () => {
    const v = readNotice(pages('ecofuel'), { floor: 102, cap: 108 });
    expect(v.readable).toBe(true);
    expect([...v.topics]).toEqual(['reservation_split']);
  });

  it.each(['fibe', 'fibe-b'])('Fibe (%s): only the bid rules', (name) => {
    expect(topics(readNotice(pages(name), { floor: 170, cap: 179 }))).toEqual(['bid_rules']);
  });

  it('Shree Siddhivinayak: the category table only, no share figure of the offer', () => {
    const v = readNotice(pages('shree'), { floor: 130, cap: 142 });
    expect(v.topics.has('offer_shares')).toBe(false);
    expect(figures(v)).toEqual({});
  });

  it('Harit: only the market maker portion', () => {
    const v = readNotice(pages('harit'), { floor: 114, cap: 120 });
    expect(topics(v)).toEqual(['market_maker']);
    expect(figures(v)).toEqual({});
  });

  it('a page that cannot be read holds the offer figures, not the company accounts', () => {
    const v = readNotice(['~~ 12 l1 ||']);
    expect(v.readable).toBe(false);
    expect([...v.topics].sort()).toEqual([...OFFER_TOPICS].sort());
    expect(v.topics.has('net_worth')).toBe(false);
  });

  it('a table that does not add up gives no number', () => {
    const v = readNotice(['The table shall be read as: Market Maker Reservation Portion 1,26,400 Net Issue to Public 23,80,800 Total Issue 25,70,200']);
    expect(v.values.totalShares).toBeUndefined();
  });
});

describe('combineVerdicts', () => {
  it('the later notice wins field by field', () => {
    const first = { readable: true, topics: new Set(['market_maker'] as const), values: { marketMakerShares: 1, qibShares: 9 } };
    const later = { readable: true, topics: new Set(['holding'] as const), values: { marketMakerShares: 2 } };
    const out = combineVerdicts([first, later]);
    expect(out.values).toEqual({ marketMakerShares: 2, qibShares: 9 });
    expect([...out.topics]).toEqual(['market_maker', 'holding']);
  });
});

describe('a later notice that cannot prove a figure', () => {
  it('cancels the earlier value instead of leaving it standing', () => {
    const later = readNotice(['~~ 12 l1 ||']);
    const out = combineVerdicts([readNotice(pages('apar'), { floor: 71, cap: 75 }), later]);
    expect(out.values.totalShares).toBeUndefined();
    expect(out.values.marketMakerShares).toBeUndefined();
    expect(out.values.netWorth?.new).toBe(1636.55);
  });

  it('"should be read in conjunction with" is not a correction', () => {
    expect(readNotice(['This should be read in conjunction with the Red Herring Prospectus.']).readable).toBe(false);
  });
});

describe('readSplit (the reservation limits a notice changes)', () => {
  const read = (name: string) =>
    readNotice(JSON.parse(fs.readFileSync(new URL(`../../fixtures/corrigendum/${name}.json`, import.meta.url), 'utf8')).pages);

  it('reads the new set Eco Fuel prints, and the set it replaces', () => {
    const v = read('ecofuel');
    expect(v.topics.has('reservation_split')).toBe(true);
    expect(v.values.allocationPct).toEqual({ qib: 50, nii: 15, retail: 35 });
    expect(v.values.supersededPct).toEqual({ qib: 1.03, nii: 34.98, retail: 63.99 });
  });

  // Fail safe: a passage on the reservation with no new set printed holds the limits, changed or not.
  it.each(['apar', 'fibe-b', 'harit', 'incred', 'shree', 'shree-first'])('%s has a reservation passage, so no limits are shown', (name) => {
    const v = read(name);
    expect(v.topics.has('reservation_split')).toBe(true);
    expect(v.values.supersededPct).toEqual({});
    expect(v.values.allocationPct).toBeUndefined();
  });

  it('fibe has no reservation passage, so its limits stay', () => {
    expect(read('fibe').topics.has('reservation_split')).toBe(false);
  });

  it('gives no new set when only one category is printed old and new', () => {
    expect(readSplit('QIB Portion: Not more than 40% of the Net Issue, QIB Portion: Not more than 50% of the Net Issue')).toEqual({
      changed: true,
      superseded: { qib: 40 },
    });
  });
});

describe('a reservation passage holds the limits, however it is worded', () => {
  const OLD = 'QIB Portion: Not more than 1.03% of the Net Issue';
  it.each([
    ['old and new columns', 'Existing Revised QIB Portion Not more than 1.03% Not more than 50%'],
    ['one label, read as', `${OLD} shall be read as Not more than 50% of the Net Issue`],
    ['glued words', 'QIBPortion:Notmorethan 50%ofthe Net Issue shall be readas'],
    ['bare percentages', 'QIB Portion 40% shall be read as 50%'],
    ['a substitution block', 'The definition of QIB Portion is being substituted with the following: the portion kept for them'],
    ['a share count', 'The Retail Portion shall be read as 36,48,000 Equity Shares'],
    ['the regulation', 'In terms of Regulation 6(2) the offer shall be read as made with 75% to them'],
    ['no correction wording at all', 'Non-Institutional Investors 15%'],
  ])('%s', (_, text) => {
    expect(readNotice([text]).topics.has('reservation_split')).toBe(true);
    expect(readNotice([text]).values.supersededPct).toBeDefined();
  });

  // Review 3 (B1): spellings and a count without the word "shares".
  it.each([
    ['RIIs', 'RIIs: 35% shall be read as 10%'],
    ['RII', 'RII 10%'],
    ['NIIs', 'NIIs 15%'],
    ['QIBs', 'QIBs shall be read as 75%'],
    ['an en dash', 'Non\u2013Institutional Bidders: 34.98% shall be read as 15%'],
    ['an em dash and a hard space', 'Non\u2014Institutional\u00a0Investors 15 per cent'],
    ['a soft hyphen', 'Insti\u00adtutional Non-Insti\u00adtutional 15%'],
    ['a count without "shares"', 'Retail Portion: 3,51,000 shall be read as 12,28,500'],
    ['an ungrouped count', 'Retail Portion 351000 shall be read as 1228500'],
    ['a four digit count', 'QIB Portion 9600'],
    ['individual applicants', 'Individual Applicants 50%'],
  ])('holds %s', (_, text) => {
    expect(readNotice([text]).topics.has('reservation_split')).toBe(true);
  });

  it.each([
    ['a date change', 'The Issue closes on December 23, 2026 instead of December 22, 2026 for Retail Individual Investors'],
    ['a bid limit in rupees', 'Retail Individual Investors may bid up to Rs. 2,00,000 shall be read as \u20B9 5,00,000'],
    ['a regulation year', 'QIBs as defined in the SEBI ICDR Regulations, 2018 shall be read as such'],
    ['a figure with no category', 'Fresh issue of 57,77,0533 aggregating Rs 750 crore; net worth 1,636.55'],
    ['an address', 'The registered office shall be read as Plot 12, Pune 411 057'],
  ])('does not hold for %s', (_, text) => {
    expect(reservationPassage(text)).toBe(false);
  });

  it('takes the new set from the sentence that prints it whole', () => {
    const text = 'It should be read as: not more than 50% of the Net Issue for QIBs, not less than 15% of the Net Issue for Non-Institutional Investors and not less than 35% of the Net Issue for Individual Investors';
    expect(readNotice([text]).values.allocationPct).toEqual({ qib: 50, nii: 15, retail: 35 });
  });

  it('claims nothing about an unreadable scan', () => {
    expect(readNotice(['unreadable scan']).values.supersededPct).toBeUndefined();
  });

  it('keeps what an earlier notice replaced when a later one cannot be read', () => {
    const first = readNotice(JSON.parse(fs.readFileSync(new URL('../../fixtures/corrigendum/ecofuel.json', import.meta.url), 'utf8')).pages);
    const both = combineVerdicts([first, { readable: false, topics: new Set(['reservation_split']), values: {} }]);
    expect(both.values).toEqual({ supersededPct: { qib: 1.03, nii: 34.98, retail: 63.99 } });
  });
});
