import { afterEach, describe, expect, it, vi } from 'vitest';

// The live decision of the merge step under the owner's source order, with real shapes from production 23 Dec 2026.
const judge = vi.hoisted(() => ({ verdict: null as null | { winner: string; ruleSet: string; designatedMissing: boolean }, unavailable: false }));
vi.mock('../../../src/services/rank-order-live.js', () => ({
  judgeByOwnersOrder: async () => {
    const mode = process.env.ENABLE_RANK_TABLE_ORDER ?? 'off';
    if (mode === 'off') return { mode };
    return judge.unavailable ? { mode, unavailable: 'relation write_path_rank_rules does not exist' } : { mode, verdict: judge.verdict };
  },
}));

const { DataConsolidationService } = await import('../../../src/services/data-consolidation-service.js');

const conflicts = { upsertConflict: vi.fn(async () => ({})) };
const service = () => new DataConsolidationService({ findByIPO: async () => [], trackFieldUpdate: async () => ({}) } as never, conflicts as never);
const run = async (field: string, stored: [string, unknown], incoming: [string, unknown]) => {
  const s = service() as unknown as { resolveConflict: (p: Record<string, unknown>) => Promise<{ finalValue: unknown; conflictReason?: string }> };
  return s.resolveConflict({
    ipoId: '11111111-1111-1111-1111-111111111111', tableName: 'ipos', fieldName: field, ipoStatus: 'UPCOMING', rules: { sources: [] },
    existingSource: stored[0], existingValue: stored[1], existingValueNormalized: stored[1],
    incomingSource: incoming[0], incomingValue: incoming[1], incomingValueNormalized: incoming[1],
  });
};
const verdict = (winner: string) => ({ winner, ruleSet: 'BSE_MAINBOARD', designatedMissing: false });

afterEach(() => {
  delete process.env.ENABLE_RANK_TABLE_ORDER;
  judge.verdict = null;
  judge.unavailable = false;
  conflicts.upsertConflict.mockClear();
});

describe('merge step under the source-order switch', () => {
  const openDate = () => run('openDate', ['CHITTORGARH', '2026-12-22'], ['BSE', '2026-12-23']);

  it.each(['off', 'report'])('%s: the live hold keeps the value against a lower-ranked source', async (mode) => {
    process.env.ENABLE_RANK_TABLE_ORDER = mode;
    judge.verdict = verdict('INCOMING');
    expect((await run('openDate', ['BSE', '2026-12-22'], ['CHITTORGARH', '2026-12-23'])).finalValue).toBe('2026-12-22');
  });

  it.each(['off', 'report'])('%s: a better source gets through the live hold (D203 fix 1)', async (mode) => {
    process.env.ENABLE_RANK_TABLE_ORDER = mode;
    judge.verdict = verdict('INCOMING');
    expect((await openDate()).finalValue).toBe('2026-12-23');
  });

  it('on: the higher-ranked exchange gets through the live hold', async () => {
    process.env.ENABLE_RANK_TABLE_ORDER = 'on';
    judge.verdict = verdict('INCOMING');
    expect((await openDate()).finalValue).toBe('2026-12-23');
  });

  it('on: a lower-ranked source stays out', async () => {
    process.env.ENABLE_RANK_TABLE_ORDER = 'on';
    judge.verdict = verdict('EXISTING');
    expect((await run('lotSize', ['BSE', 100], ['CHITTORGARH', 110])).finalValue).toBe(100);
  });

  it('on: a held value is kept and recorded for checking', async () => {
    process.env.ENABLE_RANK_TABLE_ORDER = 'on';
    judge.verdict = verdict('HELD');
    const out = await run('priceRangeMin', ['DRHP', 166], ['BSE', 66]);
    expect(out).toMatchObject({ finalValue: 166, conflictReason: 'HELD_EXCHANGE_DISAGREES_WITH_DOCUMENT' });
    expect(conflicts.upsertConflict).toHaveBeenCalledWith(expect.objectContaining({ resolutionReason: 'HELD_EXCHANGE_DISAGREES_WITH_DOCUMENT' }));
  });

  // W4: an unreadable rank table may keep an ordered value, but it never beats an admin or the status updater.
  it('on, table unreadable: an ordered field keeps the shown value', async () => {
    process.env.ENABLE_RANK_TABLE_ORDER = 'on';
    judge.unavailable = true;
    expect((await run('registrar', ['CHITTORGARH', 'Kfin Technologies Limited'], ['ADMIN', 'Cameo Corporate Services Limited'])).finalValue).toBe('Cameo Corporate Services Limited');
    expect((await run('lotSize', ['CHITTORGARH', 110], ['BSE', 100])).finalValue).toBe(110);
    expect((await run('status', ['NSE', 'UPCOMING'], ['ADMIN', 'OPEN'])).finalValue).toBe('OPEN');
  });

  // A source moving its own value needs no order between sources, so the normal rules decide, as with the switch off.
  it('on, table unreadable: a source refreshing its own value is judged as with the switch off', async () => {
    const refresh = () => run('openDate', ['BSE', '2026-12-22'], ['BSE', '2026-12-23']);
    const off = (await refresh()).finalValue;
    process.env.ENABLE_RANK_TABLE_ORDER = 'on';
    judge.unavailable = true;
    expect((await refresh()).finalValue).toBe(off);
    expect(off).toBe('2026-12-23');
  });
});
