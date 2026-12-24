/** Apar Advertisers: the stored figures are those ipodhan.com staging served on 24 Dec 2026. */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { planCorrections, type StoredFigures } from '../../../src/services/corrigendum-apply';
import { readNotice } from '../../../src/services/corrigendum-verdict';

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

  it('does not take "no offer for sale" for granted', () => {
    const unknown = structuredClone(stored);
    unknown.details!.ofsIssue = '50000000.00';
    const plan = planCorrections(verdict, unknown, 'apply');
    expect(plan.find((c) => c.column === 'freshSharesAtCap')?.value).toBeNull();
    expect(plan.find((c) => c.column === 'sharesPostIssue')?.value).toBeNull();
  });

  it('fills, in apply mode, a figure this step blanked while on hold', () => {
    const blank = structuredClone(stored);
    blank.details!.marketMakerShares = null;
    expect(planCorrections(verdict, blank, 'apply').some((c) => c.column === 'marketMakerShares')).toBe(false);
    const plan = planCorrections(verdict, blank, 'apply', new Set(['ipo_details|d|marketMakerShares']));
    expect(plan.find((c) => c.column === 'marketMakerShares')?.value).toBe(126400);
  });

  it('plans nothing once the rows are corrected', () => {
    const after = structuredClone(stored);
    for (const c of planCorrections(verdict, stored, 'apply')) {
      const all = [after.ipo, after.details, after.financialData, ...after.valuations, ...after.statements];
      all.find((r) => r?.id === c.rowId)![c.column] = String(c.value);
    }
    expect(planCorrections(verdict, after, 'apply')).toEqual([]);
  });

  it('blanks a touched figure that could not be read (Harit market maker shares)', () => {
    const harit = readNotice(
      JSON.parse(fs.readFileSync(new URL('../../fixtures/corrigendum/harit.json', import.meta.url), 'utf8')).pages
    );
    expect(planCorrections(harit, stored, 'apply').map((c) => [c.column, c.value])).toEqual([['marketMakerShares', null]]);
  });
});
