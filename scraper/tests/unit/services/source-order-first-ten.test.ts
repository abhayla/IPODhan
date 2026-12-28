import { describe, expect, it, vi } from 'vitest';
import { priceBandFailsCheck, rankUnderOrder, SEED_RANK_RULES, type OrderContext } from '@ipodhan/shared/write-path';
import { parsePriceBand } from '../../../src/scrapers/bse-api-scraper.js';
import { checkingFetchers, failingWalkAnswer, ownersOrderPrefersDocument, type RankOrderDeps } from '../../../src/services/rank-order-live.js';

const sme: OrderContext = { segment: 'SME', listingExchanges: ['NSE'], designatedExchange: null, bookBuilt: true };
const deps: RankOrderDeps = { loadContext: async () => sme, loadRules: async () => SEED_RANK_RULES };
const ON = { ENABLE_RANK_TABLE_ORDER: 'on' };

describe('D202 source order: first ten fields', () => {
  it('ranks an SME price band advert above Chittorgarh for a date', () => {
    const rank = (source: string, docType?: string) => rankUnderOrder(SEED_RANK_RULES, sme, 'NSE_SME', 'open_date', { source, docType })!;
    expect(rank('DRHP', 'PRICE_BAND_AD')).toBeLessThan(rank('CHITTORGARH'));
    expect(rank('NSE')).toBeLessThan(rank('DRHP', 'PRICE_BAND_AD'));
  });

  it('fails a band that is reversed or wider than 120% of its floor', () => {
    expect([priceBandFailsCheck(105, 100), priceBandFailsCheck(100, 121), priceBandFailsCheck(100, 120), priceBandFailsCheck(undefined, 120), priceBandFailsCheck(14.25, 17.1)]).toEqual([true, true, false, false, false]);
  });

  it('refuses a BSE pair printed cap first only with the switch on', () => {
    expect(parsePriceBand('105.00-100.00')).toEqual({ min: 100, max: 105 });
    vi.stubEnv('ENABLE_RANK_TABLE_ORDER', 'on');
    expect(parsePriceBand('105.00-100.00')).toEqual({});
    vi.unstubAllEnvs();
  });

  it("judges a walk band by the source's own two ends, not the old stored end", async () => {
    // Stored 100-105 (an older or lower source); the exchange now states 120-126.
    const dbx = { execute: async () => [{ floor: 100, cap: 105, closeDate: '2026-08-31' }] };
    const source = (ends: Record<string, number>) => checkingFetchers(dbx, {
      NSE: async (_ipo: string, _table: string, _row: string, field: string) =>
        field in ends ? { outcome: 'SUPPLIED', value: ends[field] } : { outcome: 'NOT_PRINTED' },
    }, ON).NSE;
    const ask = (fetch: ReturnType<typeof source>, field: string) => fetch('ipo-1', 'ipos', '', field);

    const revised = source({ priceRangeMin: 120, priceRangeMax: 126 });
    expect((await ask(revised, 'priceRangeMin')).outcome).toBe('SUPPLIED');
    expect((await ask(revised, 'priceRangeMax')).outcome).toBe('SUPPLIED');

    const impossible = source({ priceRangeMin: 100, priceRangeMax: 150 });
    expect((await ask(impossible, 'priceRangeMin')).outcome).toBe('CHECK_FAILED');
    expect((await ask(impossible, 'priceRangeMax')).outcome).toBe('CHECK_FAILED');

    // One end only: both ends come from the same source answer or neither is written (D203).
    expect((await ask(source({ priceRangeMin: 120 }), 'priceRangeMin')).outcome).toBe('CHECK_FAILED');
    expect((await ask(source({ priceRangeMax: 106 }), 'priceRangeMax')).outcome).toBe('CHECK_FAILED');
    // A good end carries the other one, so the walk writes both together.
    expect(await ask(revised, 'priceRangeMin')).toMatchObject({ value: 120, pairedBandValue: 126 });
  });

  it('pairs an end the document already stores (credited) with its stored value', async () => {
    const dbx = { execute: async () => [{ floor: 100, cap: 105, closeDate: '2026-08-31' }] };
    const doc = checkingFetchers(dbx, {
      DOC: async (_ipo: string, _table: string, _row: string, field: string) =>
        field === 'priceRangeMin' ? { outcome: 'SUPPLIED', value: null, credited: 'DOCUMENT_VALUE_STORED' } : { outcome: 'SUPPLIED', value: 106 },
    }, ON).DOC;
    expect(await doc('ipo-1', 'ipos', '', 'priceRangeMax')).toMatchObject({ value: 106, pairedBandValue: 100 });
  });

  it('refuses a walk answer that cannot be true beside what is stored', () => {
    const stored = { floor: 100, cap: 105, closeDate: '2026-08-31' };
    expect(failingWalkAnswer('price_range_max', 150, stored)).not.toBeNull();
    expect(failingWalkAnswer('price_range_max', 106, stored)).toBeNull();
    expect(failingWalkAnswer('initiation_of_refunds_date', '2026-08-20', stored)).not.toBeNull();
    expect(failingWalkAnswer('initiation_of_refunds_date', '2026-09-02', stored)).toBeNull();
  });

  it('lets an offer document replace a website value, not an exchange or another document', async () => {
    const prefers = (source: string, env = ON) =>
      ownersOrderPrefersDocument({ ipoId: 'x', column: 'leadManagers', incomingDocType: 'RHP', priorOf: async () => ({ source }) }, deps, env);
    expect([await prefers('CHITTORGARH'), await prefers('NSE'), await prefers('DRHP'), await prefers('ADMIN')]).toEqual([true, false, false, false]);
    expect(await prefers('CHITTORGARH', {})).toBe(false);
  });
});
