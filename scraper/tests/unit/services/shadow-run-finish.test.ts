import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const notifyOwner = vi.fn();
vi.mock('../../../src/services/owner-notify.js', () => ({ notifyOwner: (...a: unknown[]) => notifyOwner(...a) }));

import { shadowGate, resetShadowCounters, getWinnerCompareCounters, resetWinnerCompareCounters, winnerCompareFromRow, SEED_RANK_RULES } from '@ipodhan/shared/write-path';
import { finishShadowRun } from '../../../src/services/shadow-run-finish.js';

const stored = { segment: 'MAINBOARD', listingExchanges: ['NSE'], issueType: 'BOOK_BUILDING', lotSize: 100, faceValue: 10 };
const slowLoader = { load: () => new Promise<typeof SEED_RANK_RULES>((r) => setTimeout(() => r(SEED_RANK_RULES), 50)) };
const brokenLoader = { load: async () => { throw new Error('table missing'); } };

describe('finishShadowRun (W6 shadow counts complete before enforce)', () => {
  beforeEach(() => { resetWinnerCompareCounters(); resetShadowCounters(); notifyOwner.mockReset(); });

  it('counts a compare that is still loading the rank table when the run ends', async () => {
    shadowGate({ door: 't.door', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: { ...winnerCompareFromRow(stored), rankRules: slowLoader } });
    expect(getWinnerCompareCounters()['t.door|NSE']).toBeUndefined();
    await finishShadowRun();
    expect(notifyOwner).not.toHaveBeenCalled();
    // finish flushes (and clears) the counters, so the proof is that nothing was lost before the flush: re-run and read before flush
    shadowGate({ door: 't.door', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: { ...winnerCompareFromRow(stored), rankRules: slowLoader } });
    const { awaitPendingWinnerCompares } = await import('@ipodhan/shared/write-path');
    expect((await awaitPendingWinnerCompares(1000)).timedOut).toBe(false);
    expect(getWinnerCompareCounters()['t.door|NSE'].compares).toBe(1);
  });

  it('gives up after the bound instead of hanging the exit', async () => {
    const never = { load: () => new Promise<never>(() => {}) };
    shadowGate({ door: 't.door', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: { ...winnerCompareFromRow(stored), rankRules: never } });
    const t0 = Date.now();
    await finishShadowRun(100);
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it('alerts the owner when any compare was skipped as RANK_RULES_UNAVAILABLE', async () => {
    shadowGate({ door: 't.door', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: { ...winnerCompareFromRow(stored), rankRules: brokenLoader } });
    shadowGate({ door: 't.door', source: 'NSE', fields: { lotSize: 50 }, winnerCompare: winnerCompareFromRow(stored) });
    await finishShadowRun();
    expect(notifyOwner).toHaveBeenCalledTimes(1);
    expect(notifyOwner.mock.calls[0][1]).toContain('2 skipped');
    expect(notifyOwner.mock.calls[0][2]).toMatchObject({ dedupeKey: 'rank-rules-unavailable' });
  });
});

describe('every shadow door passes a rank-rules database to the compare (W6 loader)', () => {
  const read = (p: string): string => readFileSync(resolve(__dirname, '../../../../', p), 'utf8');
  it.each([
    ['packages/shared/src/repositories/ipo-repository.ts', /winnerCompareFromRow\(storedForCompare, skipReason, inCallerTx \? undefined : \(this\.db as never\)\)/],
    ['scraper/src/services/data-persister.ts', /winnerCompareFromRow\([^)]*, db as never\)/],
    ['scraper/src/services/filing-persister.ts', /winnerCompareFromRow\([^)]*, deps\.rankRulesDb\)/],
  ])('%s', (file, shape) => {
    expect(read(file)).toMatch(shape);
  });
  it('the filing persister deps builder supplies rankRulesDb', () => {
    expect(read('scraper/src/services/filing-persist-deps.ts')).toMatch(/rankRulesDb: db as never/);
  });
});

describe('every exit of the scraper CLI finishes the shadow run (W6 counts complete)', () => {
  const src = readFileSync(resolve(__dirname, '../../../src/index.ts'), 'utf8');
  it.each(['live', 'closed', 'opening', 'price'])('the %s job awaits finishRun before process.exit', (job) => {
    expect(src).toMatch(new RegExp(`await finishRun\\(\\);\\s*process\\.exit\\(${job}ExitCode\\)`));
  });
  it('the unhandled-error exit awaits finishShadowRun before process.exit(1)', () => {
    expect(src).toMatch(/Scraper CLI failed with unhandled error[\s\S]*?await finishShadowRun\(\);\s*await flushOwnerNotify\(\);\s*process\.exit\(1\)/);
  });
});
