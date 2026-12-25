/** Apar Advertisers: the stored figures are those ipodhan.com staging served on 24 Dec 2026. */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { planCorrections, type StoredFigures } from '../../../src/services/corrigendum-apply';
import { combineVerdicts, readNotice } from '../../../src/services/corrigendum-verdict';

const verdict = readNotice(
  JSON.parse(fs.readFileSync(new URL('../../fixtures/corrigendum/apar.json', import.meta.url), 'utf8')).pages,
  { floor: 71, cap: 75 }
);

const stored: StoredFigures = {
  ipo: { id: 'i', key: '', issueSize: '187440000.00' },
  details: {
    id: 'd', key: '', marketMakerShares: '120000', sharesPreIssue: '7010000', sharesPostIssue: '9509200',
    freshIssue: '187440000.00',
  },
  valuations: [
    {
      id: 'v', key: 'v', priceCap: '75.00', ofsShares: null, totalSharesAtCap: '2499200', freshSharesAtCap: '2499200',
      sharesAtCap: '2499200', mcapAtCap: '71.32',
    },
  ],
  reservation: [{ id: 'q', key: 'QIB', shares: '1185600' }],
  financialData: { id: 'f', key: '', netWorth: '16.42', promoterHoldingPostIssue: '73.72' },
  statements: [{ id: 's', key: '2026', fiscalYear: 2026, netWorth: '1642.29' }],
};

const written = (mode: 'apply' | 'hold') =>
  Object.fromEntries(planCorrections(verdict, stored, mode).map((c) => [`${c.table}.${c.column}`, c.value]));

describe('planCorrections', () => {
  it('writes the corrected figures and the ones worked out from them', () => {
    expect(written('apply')).toEqual({
      'ipo_valuation.totalSharesAtCap': 2507200,
      'ipo_valuation.freshSharesAtCap': 2507200,
      'ipo_valuation.sharesAtCap': 2507200,
      'ipo_valuation.mcapAtCap': 71.38,
      'ipo_details.sharesPostIssue': 9517200,
      'ipo_details.marketMakerShares': 126400,
      'ipo_details.freshIssue': 188040000,
      'financial_statements.netWorth': 1636.55,
      'ipos.issueSize': 188040000,
      'financial_data.netWorth': 16.37,
      'financial_data.promoterHoldingPostIssue': 73.65,
    });
  });

  it('in hold mode blanks the same figures and keeps what was proposed for the admin', () => {
    const plan = planCorrections(verdict, stored, 'hold');
    expect(plan.map((c) => c.value).filter((v) => v !== null)).toEqual([]);
    expect(plan.find((c) => c.column === 'marketMakerShares')).toMatchObject({ old: 120000, proposed: 126400 });
    expect(plan).toHaveLength(Object.keys(written('apply')).length);
  });

  it('leaves the fresh count alone when there is an offer for sale', () => {
    const sold = structuredClone(stored);
    sold.details!.ofsIssue = '50000000.00';
    const columns = planCorrections(verdict, sold, 'hold').map((c) => c.column);
    expect(columns).toContain('totalSharesAtCap');
    expect(columns).not.toContain('freshSharesAtCap');
    expect(columns).not.toContain('freshIssue');
  });

  it('plans nothing once the rows are corrected', () => {
    const after = structuredClone(stored);
    for (const c of planCorrections(verdict, stored, 'apply')) {
      const all = [after.ipo, after.details, after.financialData, ...after.valuations, ...after.statements];
      all.find((r) => r?.id === c.rowId)![c.column] = String(c.value);
    }
    expect(planCorrections(verdict, after, 'apply')).toEqual([]);
  });

  it('leaves a market maker count that cannot be checked (no category counts)', () => {
    const harit = readNotice(
      JSON.parse(fs.readFileSync(new URL('../../fixtures/corrigendum/harit.json', import.meta.url), 'utf8')).pages
    );
    expect(planCorrections(harit, stored, 'hold')).toEqual([]);
  });
});

const harit = readNotice(
  JSON.parse(fs.readFileSync(new URL('../../fixtures/corrigendum/harit.json', import.meta.url), 'utf8')).pages,
  { floor: 114, cap: 120 }
);
const none = { valuations: [], reservation: [], financialData: null, statements: [] };

describe('hold keeps what already agrees with the corrected filing', () => {
  /** ipodhan.com serves 18.80 crore for Apar: 25,07,200 x 75 = 18,80,40,000, already the corrected amount. */
  it('keeps the live issue size and a market capitalisation that are already corrected', () => {
    const live = structuredClone(stored);
    live.ipo!.issueSize = '188000000.00';
    live.valuations[0].mcapAtCap = '71.38';
    const columns = planCorrections(verdict, live, 'hold').map((c) => c.column);
    expect(columns).not.toContain('issueSize');
    expect(columns).not.toContain('mcapAtCap');
    expect(columns).toContain('freshIssue');
  });

  it('keeps a corrected issue size when an offer for sale cannot be ruled out (production, no details)', () => {
    const prod: StoredFigures = {
      ...structuredClone(stored),
      details: null,
      ipo: { id: 'i', key: '', issueSize: '188000000.00' },
    };
    prod.valuations[0].freshSharesAtCap = '2507200';
    const columns = planCorrections(verdict, prod, 'hold').map((c) => c.column);
    expect(columns).not.toContain('issueSize');
    expect(columns).not.toContain('freshSharesAtCap');
    expect(columns).toContain('totalSharesAtCap');
  });

  /** Harit on staging, 24 Dec: 58,33,200 shares less the categories 55,40,400 is the stored 2,92,800. */
  const haritStored: StoredFigures = {
    ...none,
    valuations: [{ id: 'v', key: 'v', totalSharesAtCap: '5833200', freshSharesAtCap: '5833200', priceCap: '120' }],
    ipo: { id: 'i', key: '', issueSize: '700000000.00', priceRangeMax: 120 },
    details: {
      id: 'd', key: '', marketMakerShares: '292800', sharesPreIssue: '14832000', sharesPostIssue: '20665200',
      qibSharesOffered: '52800', niiSharesOffered: '1386000', retailSharesOffered: '4101600',
      freshIssue: '700000000.00', ofsIssue: '0.00',
    },
  };

  it.each(['hold', 'apply'] as const)('%s: Harit does not change', (mode) => {
    expect(planCorrections(harit, haritStored, mode)).toEqual([]);
  });

  it('blanks a market maker count that does not add up', () => {
    const wrong = structuredClone(haritStored);
    wrong.details!.marketMakerShares = '300000';
    expect(planCorrections(harit, wrong, 'hold').map((c) => c.column)).toEqual(['marketMakerShares']);
  });

  it.each(['hold', 'apply'] as const)('%s: a second pass plans nothing', (mode) => {
    const rows = structuredClone(stored);
    const all = [rows.ipo, rows.details, rows.financialData, ...rows.valuations, ...rows.statements];
    for (const c of planCorrections(verdict, rows, mode)) {
      all.find((r) => r?.id === c.rowId)![c.column] = c.value === null ? null : String(c.value);
    }
    expect(planCorrections(verdict, rows, mode)).toEqual([]);
  });
});

/** The rows of the four failed reviews: a figure that is right, or that nothing disproves, stays. */
describe('nothing is blanked without a proven conflict', () => {
  const incred = readNotice(
    JSON.parse(fs.readFileSync(new URL('../../fixtures/corrigendum/incred.json', import.meta.url), 'utf8')).pages,
    { floor: 123, cap: 130 }
  );
  /** staging.ipodhan.com, 24 Dec: counts one share high, amounts right, shares after the issue wrong. */
  const live: StoredFigures = {
    ipo: { id: 'i', key: '', issueSize: '14940490000.00', priceRangeMax: 130 },
    details: {
      id: 'd', key: '', sharesPreIssue: '671061002', sharesPostIssue: '728808943',
      freshIssue: '7500000000.00', ofsIssue: '7440490000.00',
    },
    valuations: [
      {
        id: 'v', key: 'v', priceFloor: '123', priceCap: '130', ofsShares: '57234563',
        freshSharesAtFloor: '61063502', freshSharesAtCap: '57770534',
        totalSharesAtFloor: '118298065', totalSharesAtCap: '115005097', mcapAtFloor: '9005.13',
      },
    ],
    reservation: [], financialData: null, statements: [],
  };

  it('InCred keeps its amounts and floor market capitalisation', () => {
    expect(Object.fromEntries(planCorrections(incred, live, 'apply').map((c) => [c.column, c.value]))).toEqual({
      totalSharesAtFloor: 118298064,
      totalSharesAtCap: 115005096,
      freshSharesAtFloor: 61063501,
      freshSharesAtCap: 57770533,
      sharesPostIssue: 728831535,
    });
  });

  const six: Array<{ name: string; pages: string[] }> = JSON.parse(
    fs.readFileSync(new URL('../../fixtures/corrigendum/incred-six-notices.json', import.meta.url), 'utf8')
  ).notices;
  const readings = six.map((n) => readNotice(n.pages, { floor: 123, cap: 130 }));
  const orders = (items: number[]): number[][] =>
    items.length < 2 ? [items] : items.flatMap((x) => orders(items.filter((y) => y !== x)).map((o) => [x, ...o]));
  const proposedIn = (order: number[], mode: 'apply' | 'hold') =>
    planCorrections(
      combineVerdicts(order.map((i) => readings[i]), order.map(() => '2026-12-09')),
      live,
      mode
    ).map((c) => [c.column, c.value, c.proposed]);

  // Two of the six pages garble the floor fresh count; the offer-for-sale cell beside it must not stand in.
  it.each(['jansatta-page2', 'navshakti-page2'])('takes no table from %s, where the floor cell is garbled', (name) => {
    expect(readings[six.findIndex((n) => n.name === name)].values).toEqual({});
  });

  it.each(['apply', 'hold'] as const)('%s: the same InCred plan in every order of its six notices', (mode) => {
    const expected: Array<[string, number]> = [
      ['totalSharesAtFloor', 118298064],
      ['totalSharesAtCap', 115005096],
      ['freshSharesAtFloor', 61063501],
      ['freshSharesAtCap', 57770533],
      ['sharesPostIssue', 728831535],
    ];
    const all = orders([0, 1, 2, 3, 4, 5]);
    expect(all).toHaveLength(720);
    for (const order of all) {
      const plan = proposedIn(order, mode);
      expect(Object.fromEntries(plan.map(([column, , proposed]) => [column, proposed]))).toEqual(Object.fromEntries(expected));
      expect(plan.every(([, value, proposed]) => value === (mode === 'apply' ? proposed : null))).toBe(true);
    }
  });

  it('applies and blanks nothing when two readings of one date prove different counts', () => {
    const good = readings.find((r) => r.values.freshSharesCap !== undefined)!;
    const other = { ...good, values: { ...good.values, freshSharesFloor: 61063601 } };
    for (const mode of ['apply', 'hold'] as const) {
      expect(planCorrections(combineVerdicts([good, other], [null, null]), live, mode)).toEqual([]);
    }
  });

  it('leaves the stored reservation: a QIB count in a notice is not proven by arithmetic', () => {
    const held = structuredClone(stored);
    held.reservation = [{ id: 'q', key: 'QIB', shares: '1184000' }];
    for (const mode of ['apply', 'hold'] as const) {
      expect(planCorrections(verdict, held, mode).map((c) => c.table)).not.toContain('ipo_reservation');
    }
  });

  it('Apar with no details keeps the post-issue, market capitalisation and fresh amount that agree', () => {
    const prod = structuredClone(stored);
    prod.details = { id: 'd', key: '', sharesPreIssue: '7010000', sharesPostIssue: '9517200', freshIssue: '188040000' };
    prod.ipo!.issueSize = '188000000.00';
    prod.valuations[0].mcapAtCap = '71.38';
    const columns = planCorrections(verdict, prod, 'hold').map((c) => c.column);
    for (const kept of ['sharesPostIssue', 'mcapAtCap', 'freshIssue', 'issueSize']) expect(columns).not.toContain(kept);
  });

  it('an unreadable notice blanks nothing', () => {
    expect(planCorrections(readNotice(['unreadable scan']), stored, 'hold')).toEqual([]);
  });
});
