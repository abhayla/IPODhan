import { describe, expect, it, vi } from 'vitest';
import { SEED_RANK_RULES } from '@ipodhan/shared/write-path';
import { columnsTheOwnersOrderKeeps, judgeByOwnersOrder, orderWalkRanks } from '../../../src/services/rank-order-live.js';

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

// Integris: the RHP prints face value 1, BSE states 10. The advert read after the RHP owns the stored value.
describe('judgeByOwnersOrder: the filed offer document keeps holding after an advert was read', () => {
  const face = { ...input, fieldName: 'faceValue', existingSource: 'DRHP', existingDocType: 'PRICE_BAND_AD', incomingValue: '10' };
  const run = (filed: string | null, over: Partial<typeof face> = {}) => {
    const loadFiledDocumentValue = vi.fn(async () => filed);
    return judgeByOwnersOrder({ ...face, ...over }, { ...deps, loadFiledDocumentValue }, { ENABLE_RANK_TABLE_ORDER: 'on' }).then((out) => ({ out, loadFiledDocumentValue }));
  };

  it('holds the exchange while the RHP on file disagrees', async () => {
    expect((await run('1')).out).toMatchObject({ verdict: { winner: 'HELD' } });
  });

  it('lets the exchange in when the filed document agrees with it, or states nothing', async () => {
    expect((await run('10.00')).out).toMatchObject({ verdict: { winner: 'INCOMING' } });
    expect((await run(null)).out).toMatchObject({ verdict: { winner: 'INCOMING' } });
  });

  it('reads no document for a field that is never held, or for a website claim', async () => {
    expect((await run('1', { fieldName: 'openDate' })).loadFiledDocumentValue).not.toHaveBeenCalled();
    expect((await run('1', { incomingSource: 'CHITTORGARH' })).loadFiledDocumentValue).not.toHaveBeenCalled();
  });
});

describe('orderWalkRanks (the order the field-by-field walk asks sources in)', () => {
  const ask = (env: Record<string, string>, d = deps) => orderWalkRanks({ ipoId: 'ipo-1', fieldName: 'lot_size', ranks: ['DOC', 'NSE', 'BSE'] }, d, env);

  it('leaves the manifest order alone when off or report', async () => {
    expect(await ask({})).toEqual(['DOC', 'NSE', 'BSE']);
    expect(await ask({ ENABLE_RANK_TABLE_ORDER: 'report' })).toEqual(['DOC', 'NSE', 'BSE']);
  });

  it('asks the designated exchange first when on', async () => {
    expect(await ask({ ENABLE_RANK_TABLE_ORDER: 'on' })).toEqual(['BSE', 'NSE', 'DOC']);
  });

  it('keeps the manifest order when the rank table cannot load', async () => {
    expect(await ask({ ENABLE_RANK_TABLE_ORDER: 'on' }, { ...deps, loadRules: async () => { throw new Error('x'); } })).toEqual(['DOC', 'NSE', 'BSE']);
  });
});

describe('columnsTheOwnersOrderKeeps (a document may not replace a higher-ranked exchange value)', () => {
  const priors: Record<string, { source: string } | null> = { registrar: { source: 'BSE' }, faceValue: { source: 'CHITTORGARH' }, issueSize: { source: 'BSE' }, lotSize: { source: 'BSE' }, openDate: null };
  const ask = (env: Record<string, string>, d = deps) =>
    columnsTheOwnersOrderKeeps(
      { ipoId: 'ipo-1', columns: Object.keys(priors), incomingDocType: 'RHP', priorOf: async (c) => priors[c] ?? null },
      d,
      env,
    );

  it('keeps nothing when off or report', async () => {
    expect(await ask({})).toEqual([]);
    expect(await ask({ ENABLE_RANK_TABLE_ORDER: 'report' })).toEqual([]);
  });

  it('keeps only the exchange value that outranks the document when on', async () => {
    // lotSize is a held field, so the RHP takes it back from the exchange (OD-263).
    expect(await ask({ ENABLE_RANK_TABLE_ORDER: 'on' })).toEqual(['registrar']);
  });

  it('keeps every stored exchange value when the order cannot be read', async () => {
    const d = { ...deps, loadRules: async () => { throw new Error('x'); } };
    expect(await ask({ ENABLE_RANK_TABLE_ORDER: 'on' }, d)).toEqual(['registrar', 'issueSize', 'lotSize']);
  });
});
