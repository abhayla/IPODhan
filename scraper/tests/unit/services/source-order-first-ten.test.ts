import { describe, expect, it, vi } from 'vitest';
import { priceBandFailsCheck, rankUnderOrder, SEED_RANK_RULES, type OrderContext } from '@ipodhan/shared/write-path';
import { parsePriceBand } from '../../../src/scrapers/bse-api-scraper.js';
import { failingWalkAnswer, ownersOrderPrefersDocument, type RankOrderDeps } from '../../../src/services/rank-order-live.js';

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
