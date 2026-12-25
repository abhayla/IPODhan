/** Real notice text (fixtures); stored figures are those ipodhan.com staging served on 24 and 25 Dec 2026. */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { planCorrections, type StoredFigures } from '../../../src/services/corrigendum-apply';
import { combineVerdicts, readNotice } from '../../../src/services/corrigendum-verdict';

const read = (name: string) =>
  JSON.parse(fs.readFileSync(new URL(`../../fixtures/corrigendum/${name}.json`, import.meta.url), 'utf8'));
const apar = readNotice(read('apar').pages, { floor: 71, cap: 75 });
const harit = readNotice(read('harit').pages, { floor: 114, cap: 120 });
const incredBand = { floor: 123, cap: 130 };
const six = (read('incred-six-notices').notices as Array<{ pages: string[] }>).map((n) =>
  readNotice(n.pages, incredBand, {
    name: 'InCred Holdings',
    counts: { ofsShares: 57234563, totalSharesCap: 115005097, freshSharesFloor: 61063502, freshSharesCap: 57770534 },
  })
);

const none: StoredFigures = { filed: new Set(), ipo: null, details: null, valuations: [], financialData: null, statements: [] };
const aparStored: StoredFigures = {
  filed: new Set(['ipo_details|ofsIssue|']),
  ipo: { id: 'i', key: '', issueSize: '188000000.00', priceRangeMax: 75 },
  details: { id: 'd', key: '', marketMakerShares: '120000', sharesPostIssue: '9509200', freshIssue: '187440000.00', ofsIssue: '0.00' },
  valuations: [
    { id: 'v', key: 'v', totalSharesAtCap: '2499200', freshSharesAtCap: '2499200', sharesAtCap: '2499200', mcapAtCap: '71.32' },
  ],
  financialData: { id: 'f', key: '', netWorth: '16.42', promoterHoldingPostIssue: '73.72' },
  statements: [{ id: 's', key: '2026', fiscalYear: 2026, netWorth: '1642.29' }],
};
const incredStored: StoredFigures = {
  ...none,
  filed: new Set(['ipo_valuation|ofsShares|v']),
  ipo: { id: 'i', key: '', issueSize: '14940490000.00', priceRangeMax: 130 },
  details: { id: 'd', key: '', sharesPostIssue: '728808943', freshIssue: '7500000000.00', ofsIssue: '7440490000.00' },
  valuations: [
    {
      id: 'v', key: 'v', ofsShares: '57234563', mcapAtFloor: '9005.13',
      freshSharesAtFloor: '61063502', freshSharesAtCap: '57770534',
      totalSharesAtFloor: '118298065', totalSharesAtCap: '115005097',
    },
  ],
};

const planned = (...args: Parameters<typeof planCorrections>) =>
  Object.fromEntries(planCorrections(...args).map((c) => [`${c.table}.${c.column}`, c.value]));

describe('planCorrections', () => {
  it('Apar: applies the old and new pair, shows corrected share counts as awaited', () => {
    expect(planned(apar, aparStored)).toEqual({
      'ipo_valuation.totalSharesAtCap': null,
      // No offer for sale, so the fresh count changed with the offer.
      'ipo_valuation.freshSharesAtCap': null,
      'ipo_valuation.sharesAtCap': null,
      // 18.74 crore was the replaced count times the price, and no filing prints the new amount.
      'ipo_details.freshIssue': null,
      'ipo_details.marketMakerShares': null,
      'ipo_details.sharesPostIssue': null,
      'financial_statements.netWorth': 1636.55,
      'financial_data.netWorth': 16.37,
    });
  });

  it('applies an old and new pair only over the old value', () => {
    const held = structuredClone(aparStored);
    held.financialData!.promoterHoldingPostIssue = '73.71';
    expect(planned(apar, held)['financial_data.promoterHoldingPostIssue']).toBe(73.65);
  });

  const orders = (items: number[]): number[][] =>
    items.length < 2 ? [items] : items.flatMap((x) => orders(items.filter((y) => y !== x)).map((o) => [x, ...o]));

  it('InCred: the same plan in every order of its six notices', () => {
    const all = orders([0, 1, 2, 3, 4, 5]);
    expect(all).toHaveLength(720);
    for (const order of all) {
      const verdict = combineVerdicts(order.map((i) => six[i]), order.map(() => '2026-12-09'));
      // The counts the table changes are awaited; the unchanged amounts and offer for sale stay.
      expect(planned(verdict, incredStored)).toEqual({
        'ipo_valuation.totalSharesAtFloor': null,
        'ipo_valuation.totalSharesAtCap': null,
        'ipo_valuation.freshSharesAtFloor': null,
        'ipo_valuation.freshSharesAtCap': null,
        'ipo_details.sharesPostIssue': null,
      });
    }
  });

  it('awaits a count two notices of one date read differently', () => {
    const good = { ...six[1], values: { freshSharesCap: 57770534 }, unread: new Set<never>() };
    const other = { ...good, values: { freshSharesCap: 57770633 } };
    const verdict = combineVerdicts([good, other], ['2026-12-09', '2026-12-09']);
    expect(planned(verdict, incredStored)['ipo_valuation.freshSharesAtCap']).toBeNull();
  });

  describe('rule 5: total = fresh + offer for sale', () => {
    const verdictWith = (values: Record<string, number>) =>
      ({ readable: true, topics: new Set(), values, unread: new Set() }) as never;
    const offer = (ofsShares: string | null, ofsIssue: string | null): StoredFigures => ({
      ...none,
      filed: new Set(['ipo_details|ofsIssue|', 'ipo_valuation|ofsShares|v']),
      details: { id: 'd', key: '', ...(ofsIssue !== null && { ofsIssue }) },
      valuations: [{ id: 'v', key: 'v', totalSharesAtCap: '1000', freshSharesAtCap: '600', ofsShares }],
    });

    it('an offer with both parts: the total follows the corrected fresh count, and records its parts', () => {
      const [fresh, total] = planCorrections(verdictWith({ freshSharesCap: 650 }), offer('400', '400.00'));
      expect(fresh).toMatchObject({ column: 'freshSharesAtCap', value: 650 });
      expect(fresh.calculated).toBeUndefined();
      expect(total).toMatchObject({
        column: 'totalSharesAtCap',
        value: 1050,
        calculated: {
          formula: 'total = fresh + offer for sale',
          parts: { freshShares: { value: 650, from: 'correction notice' }, ofsShares: { value: 400, from: 'filing' } },
        },
      });
    });

    it('a contradiction between two printed figures shows both as awaited', () => {
      const verdict = verdictWith({ totalSharesCap: 1100, freshSharesCap: 650, ofsShares: 400 });
      expect(planned(verdict, offer('400', '400.00'))).toEqual({
        'ipo_valuation.totalSharesAtCap': null,
        'ipo_valuation.freshSharesAtCap': null,
      });
    });

    it('a missing part: the cell that no longer agrees is awaited, never calculated', () => {
      expect(planned(verdictWith({ freshSharesCap: 650 }), offer(null, null))).toEqual({
        'ipo_valuation.freshSharesAtCap': 650,
        'ipo_valuation.totalSharesAtCap': null,
      });
      expect(planned(verdictWith({ totalSharesCap: 1100 }), offer(null, null))).toEqual({
        'ipo_valuation.totalSharesAtCap': 1100,
        'ipo_valuation.freshSharesAtCap': null,
      });
    });

    it('an offer for sale with no filing receipt, or two that disagree, is no part', () => {
      const fromSite = { ...offer(null, '0.00'), filed: new Set<string>() };
      for (const stored of [fromSite, offer('400', '0.00')]) {
        expect(planned(verdictWith({ totalSharesCap: 1100 }), stored)).toEqual({
          'ipo_valuation.totalSharesAtCap': 1100,
          'ipo_valuation.freshSharesAtCap': null,
        });
      }
    });

    it('a corrected total of an offer with a sale does not say which part moved', () => {
      expect(planned(verdictWith({ totalSharesCap: 1100 }), offer('400', '400.00'))).toEqual({
        'ipo_valuation.totalSharesAtCap': 1100,
        'ipo_valuation.freshSharesAtCap': null,
      });
    });
  });

  it('Harit: awaits the market maker count the notice replaces with a blank', () => {
    expect(planned(harit, aparStored)).toEqual({ 'ipo_details.marketMakerShares': null });
  });

  it.each(['fibe', 'fibe-b', 'ecofuel', 'shree', 'shree-first'])('%s: names no stored figure, changes nothing', (name) => {
    const verdict = readNotice(read(name).pages, { floor: 130, cap: 142 });
    expect(planCorrections(verdict, aparStored)).toEqual([]);
  });

  it('an unreadable notice changes nothing', () => {
    expect(planCorrections(readNotice(['unreadable scan']), aparStored)).toEqual([]);
  });

  it('plans nothing once the rows are corrected', () => {
    const after = structuredClone(aparStored);
    for (const c of planCorrections(apar, aparStored)) {
      const rows = [after.ipo, after.details, after.financialData, ...after.valuations, ...after.statements];
      rows.find((r) => r?.id === c.rowId)![c.column] = c.value === null ? null : String(c.value);
    }
    expect(planCorrections(apar, after)).toEqual([]);
  });
});
