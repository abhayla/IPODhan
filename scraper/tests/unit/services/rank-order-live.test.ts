import { describe, expect, it, vi } from 'vitest';
import { SEED_RANK_RULES } from '@ipodhan/shared/write-path';
import { judgeByOwnersOrder } from '../../../src/services/rank-order-live.js';

// Sagar Defence, a BSE-designated dual-listed mainboard IPO.
const deps = {
  loadContext: async () => ({ segment: 'MAINBOARD' as const, listingExchanges: ['BSE', 'NSE'], designatedExchange: 'BSE', bookBuilt: true }),
  loadRules: async () => SEED_RANK_RULES,
};
const input = { ipoId: 'ipo-1', fieldName: 'openDate', existingSource: 'CHITTORGARH', incomingSource: 'BSE' };

describe('judgeByOwnersOrder', () => {
  it('asks nothing when the switch is off', async () => {
    const loadRules = vi.fn(deps.loadRules);
    expect(await judgeByOwnersOrder(input, { ...deps, loadRules }, {})).toEqual({ mode: 'off' });
    expect(loadRules).not.toHaveBeenCalled();
  });

  it.each(['report', 'on'])('gives the verdict when the switch is %s', async (mode) => {
    const out = await judgeByOwnersOrder(input, deps, { ENABLE_RANK_TABLE_ORDER: mode });
    expect(out).toMatchObject({ mode, verdict: { winner: 'INCOMING', ruleSet: 'BSE_MAINBOARD', designatedMissing: false } });
  });

  it('keeps the shown value when the rank table cannot load', async () => {
    const out = await judgeByOwnersOrder(input, { ...deps, loadRules: async () => { throw new Error('two rows'); } }, { ENABLE_RANK_TABLE_ORDER: 'on' });
    expect(out).toEqual({ mode: 'on', unavailable: 'two rows' });
  });

  it('holds an exchange band that disagrees with the RHP unless the hold is switched off', async () => {
    const band = { ...input, fieldName: 'priceRangeMin', existingSource: 'DRHP', existingDocType: 'RHP' };
    const on = await judgeByOwnersOrder(band, deps, { ENABLE_RANK_TABLE_ORDER: 'on' });
    expect(on).toMatchObject({ verdict: { winner: 'HELD' } });
    const off = await judgeByOwnersOrder(band, deps, { ENABLE_RANK_TABLE_ORDER: 'on', ENABLE_RANK_ORDER_DOCUMENT_HOLD: 'false' });
    expect(off).toMatchObject({ verdict: { winner: 'INCOMING' } });
  });
});
