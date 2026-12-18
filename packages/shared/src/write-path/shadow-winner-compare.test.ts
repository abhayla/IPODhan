import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SEED_RANK_RULES } from './rank-rules';
import { shadowGate, resetShadowCounters, flushShadowCounters } from './write-gate';
import {
  cachedRankRulesLoader, compareWithWinner, getWinnerCompareCounters, shadowWinnerCompare, resetWinnerCompareCounters, winnerCompareFromRow,
} from './shadow-winner-compare';

const NOW = new Date('2026-12-17T10:00:00Z');
const stored = { segment: 'MAINBOARD', listingExchanges: ['NSE'], issueType: 'BOOK_BUILDING', lotSize: 100, faceValue: 10, priceRangeMin: null };
const seedLoader = { load: async () => SEED_RANK_RULES };
const input = { ...winnerCompareFromRow(stored), rankRules: seedLoader };
const settle = () => new Promise((r) => setImmediate(r));

describe('compareWithWinner (W6b shadow)', () => {
  beforeEach(() => { resetWinnerCompareCounters(); resetShadowCounters(); });

  it('skips with no stored row and with an unknown board', async () => {
    expect(await compareWithWinner({ lotSize: 50 }, 'NSE', { stored: null })).toEqual({ skipped: 'NO_STORED' });
    expect(await compareWithWinner({ lotSize: 50 }, 'NSE', { stored: {}, segment: null })).toEqual({ skipped: 'RULE_SET_UNKNOWN' });
  });

  it('exchange claim beats the stored LEGACY value and is a REPLACE; equal value agrees; blank fills', async () => {
    const out = await compareWithWinner({ lotSize: 50, faceValue: 10, priceRangeMin: 90, priceRangeMax: 95 }, 'NSE', input, NOW);
    expect('lines' in out && out.lines).toEqual(expect.arrayContaining([
      { field: 'lot_size', outcome: 'REPLACES_STORED' },
      { field: 'face_value', outcome: 'AGREE_STORED' },
      { field: 'price_min', outcome: 'FILLS_BLANK' },
    ]));
  });

  it('price band with a stored band is compared by canonical name (B1)', async () => {
    const row = { ...winnerCompareFromRow({ ...stored, priceRangeMin: 85, priceRangeMax: 95 }), rankRules: seedLoader };
    const same = await compareWithWinner({ priceRangeMin: 85, priceRangeMax: 95 }, 'NSE', row, NOW);
    expect('lines' in same && same.lines).toEqual(expect.arrayContaining([{ field: 'price_min', outcome: 'AGREE_STORED' }, { field: 'price_max', outcome: 'AGREE_STORED' }]));
    const diff = await compareWithWinner({ priceRangeMin: 80, priceRangeMax: 90 }, 'NSE', row, NOW);
    expect('lines' in diff && diff.lines).toEqual(expect.arrayContaining([{ field: 'price_min', outcome: 'REPLACES_STORED' }]));
  });

  it('an engine exception is reported as ENGINE_ERROR, not as no fields (W3)', async () => {
    expect(await compareWithWinner({ lotSize: 50 }, 'NSE', { ...input, stored: new Proxy({}, { get() { throw new Error('x'); } }) })).toEqual({ skipped: 'ENGINE_ERROR' });
  });

  it('a source ranked below LEGACY-or-unranked cannot replace the stored value', async () => {
    const out = await compareWithWinner({ lotSize: 50 }, 'BSE', { ...input, venue: 'NSE', segment: 'SME' }, NOW);
    // NSE SME: BSE is not a ranked source (D22), so it makes no usable claim.
    expect('lines' in out && out.lines.find((l) => l.field === 'lot_size')?.outcome).not.toBe('REPLACES_STORED');
  });

  it('ignores non-rankable and Date fields and never throws on junk', async () => {
    expect(await compareWithWinner({ companyName: 'x', openDate: new Date() }, 'NSE', input, NOW)).toEqual({ skipped: 'NO_COMPARABLE_FIELDS' });
    await expect(compareWithWinner(null as never, 'NSE', input)).resolves.toBeDefined();
  });

  it('shadowGate counts the compare per door and source and changes nothing', async () => {
    const fields = { lotSize: 50 };
    shadowGate({ door: 'test.door', source: 'NSE', fields, winnerCompare: input });
    await settle();
    expect(fields).toEqual({ lotSize: 50 });
    expect(getWinnerCompareCounters()['test.door|NSE'].byFieldOutcome['lot_size:REPLACES_STORED']).toBe(1);
  });

  it('shadowGate without a compare input records no compare', async () => {
    shadowGate({ door: 'test.door2', source: 'NSE', fields: { lotSize: 50 } });
    await settle();
    expect(getWinnerCompareCounters()['test.door2|NSE']).toBeUndefined();
  });

  it('W3: an empty or failed stored-row read is counted as a NO_STORED skip, not dropped', async () => {
    expect(winnerCompareFromRow(null)).toEqual({ stored: null });
    shadowGate({ door: 'test.door3', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: winnerCompareFromRow(undefined) });
    await settle();
    const c = getWinnerCompareCounters()['test.door3|NSE'];
    expect(c.compares).toBe(1);
    expect(c.skipped).toEqual({ NO_STORED: 1 });
  });

  it('W5: flushShadowCounters logs the winner counters and then clears them', async () => {
    shadowGate({ door: 'test.flush', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: input });
    await settle();
    expect(getWinnerCompareCounters()['test.flush|NSE']).toBeDefined();
    flushShadowCounters();
    expect(getWinnerCompareCounters()).toEqual({});
  });

  it('W6c: winnerSource sets the engine source and the counter key; skipWinnerCompare counts nothing', async () => {
    shadowGate({ door: 'filing.door', source: 'DRHP', winnerSource: 'RHP', fields: { lotSize: 50 }, winnerCompare: input });
    await settle();
    expect(getWinnerCompareCounters()['filing.door|RHP']).toBeDefined();
    expect(getWinnerCompareCounters()['filing.door|DRHP']).toBeUndefined();
    shadowGate({ door: 'inner.door', source: 'DRHP', fields: { lotSize: 50 }, winnerCompare: input, skipWinnerCompare: true });
    await settle();
    expect(getWinnerCompareCounters()['inner.door|DRHP']).toBeUndefined();
  });

  it('W6e: each reason for a missing stored row is its own skip; no reason stays NO_STORED', async () => {
    for (const reason of ['TXN_BOUND', 'NEW_IPO', 'READ_FAILED'] as const) {
      expect(await compareWithWinner({ lotSize: 50 }, 'NSE', winnerCompareFromRow(null, reason))).toEqual({ skipped: reason });
    }
    expect(await compareWithWinner({ lotSize: 50 }, 'NSE', winnerCompareFromRow(null))).toEqual({ skipped: 'NO_STORED' });
    expect(winnerCompareFromRow(stored, 'NEW_IPO').skipReason).toBeUndefined();
  });

  it('W6e: shadowGate counts a NEW_IPO insert separately from other skips', async () => {
    shadowGate({ door: 'test.new', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: winnerCompareFromRow(null, 'NEW_IPO') });
    await settle();
    shadowGate({ door: 'test.new', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: winnerCompareFromRow(undefined) });
    await settle();
    expect(getWinnerCompareCounters()['test.new|NSE'].skipped).toEqual({ NEW_IPO: 1, NO_STORED: 1 });
  });
  it('W6: no loader supplied is RANK_RULES_UNAVAILABLE, never a seed fallback', async () => {
    const { rankRules: _drop, ...noLoader } = input;
    expect(await compareWithWinner({ lotSize: 50 }, 'NSE', noLoader, NOW)).toEqual({ skipped: 'RANK_RULES_UNAVAILABLE', problem: 'no rank-rules loader supplied by the caller' });
  });

  it('W6: a table that cannot be read skips with its cause and counts it', async () => {
    const broken = { load: async () => { throw new Error('write_path_rank_rules is not usable: x', { cause: { message: 'relation missing' } }); } };
    const out = await compareWithWinner({ lotSize: 50 }, 'NSE', { ...input, rankRules: broken }, NOW);
    expect(out).toEqual({ skipped: 'RANK_RULES_UNAVAILABLE', problem: 'write_path_rank_rules is not usable: x (cause: relation missing)' });
    await shadowWinnerCompare('test.unavail', 'NSE', { lotSize: 50 }, { ...input, rankRules: broken });
    expect(getWinnerCompareCounters()['test.unavail|NSE'].skipped).toEqual({ RANK_RULES_UNAVAILABLE: 1 });
  });

  it('W6: the edited table decides, not the seed (admin moved BSE above NSE)', async () => {
    const edited = structuredClone(SEED_RANK_RULES);
    for (const g of Object.keys(edited.ruleSets['NSE_MAINBOARD'].groups)) {
      (edited.ruleSets['NSE_MAINBOARD'].groups as Record<string, unknown>)[g] = [['LEGACY'], ['NSE']];
    }
    const out = await compareWithWinner({ lotSize: 50 }, 'NSE', { ...input, rankRules: { load: async () => edited } }, NOW);
    expect('lines' in out && out.lines.find((l) => l.field === 'lot_size')?.outcome).toBe('KEEPS_STORED');
  });
  it('W6: the cached loader reads once a minute per database and shares one failure', async () => {
    let clock = 0;
    const execute = vi.fn().mockRejectedValue(new Error('db down'));
    const loader = cachedRankRulesLoader({ execute } as never, () => clock);
    expect(cachedRankRulesLoader({ execute } as never)).not.toBe(loader);
    await expect(loader.load()).rejects.toThrow('db down');
    await expect(loader.load()).rejects.toThrow('db down');
    expect(execute).toHaveBeenCalledTimes(1);
    clock = 60_000;
    await expect(loader.load()).rejects.toThrow('db down');
    expect(execute).toHaveBeenCalledTimes(2);
  });
});
