import { describe, it, expect, vi } from 'vitest';
import {
  runFinalSubscriptionPass,
  isFinalFigureDue,
  buildFinalSubscriptionPassDeps,
  isSubscriptionWriteProtected,
  finalPassDoneKey,
  finalPassSpacingKey,
  finalPassAttemptsKey,
  FINAL_SUBSCRIPTION_READER_VERSION,
  FINAL_PASS_MAX_ATTEMPTS,
  type FinalPassDeps,
  type FinalPassCandidate,
  type StoredReading,
} from '../../src/scheduler/final-subscription-pass.js';
import type { ScrapedSubscription } from '../../src/utils/validators.js';

// OD-176. Real case: Encube Ethicals closed Mon 2026-12-07, stored 81.75x, exchange final 85.96x.
const ENCUBE: FinalPassCandidate = { id: 'ipo-encube', companyName: 'Encube Ethicals Ltd', symbol: 'ENCUBE', closeDate: '2026-12-07' };
const sub = (total: number): ScrapedSubscription =>
  ({ ipoCompanyName: 'Encube Ethicals Ltd', qibSubscription: 1, niiSubscription: 1, retailSubscription: 1, totalSubscription: total, coverage: 'CONSOLIDATED', totalSharesBid: 100, timestamp: '2026-12-07T13:00:00.000Z', exchangeTimed: true }) as ScrapedSubscription;

// IST instants as UTC: 20:05 IST = 14:35Z, 19:35 IST = 14:05Z (still the 19:30 scan, D297).
const closeDayAt2005 = new Date('2026-12-07T14:35:00Z');
const closeDayAt1935 = new Date('2026-12-07T14:05:00Z');
const nextMorning = new Date('2026-12-08T03:30:00Z'); // 09:00 IST
const threeDaysLater = new Date('2026-12-10T05:00:00Z');

// A stored reading taken after bidding closed (18:30 IST on the close day) and one taken before it.
const after = (total: number, hasShares = true, confirmed = false): StoredReading => ({ id: 'snap-0', total, at: '2026-12-07T13:00:00.000Z', hasShares, confirmed });
const before = (total: number): StoredReading => ({ id: 'snap-0', total, at: '2026-12-07T08:00:00.000Z', hasShares: true, confirmed: false });

function makeDeps(over: Partial<FinalPassDeps> = {}) {
  const done = new Set<string>();
  let attempts = 0;
  const holds = new Map<string, string>();
  const doneKey = (id: string, stage: string) => `${stage}:${id}`;
  const deps: FinalPassDeps = {
    loadCandidates: vi.fn().mockResolvedValue([ENCUBE]),
    isDone: vi.fn(async (id, stage) => done.has(doneKey(id, stage))),
    claimAttempt: vi.fn(async () => ++attempts),
    markDone: vi.fn(async (id, stage) => { done.add(doneKey(id, stage)); }),
    fetchFinal: vi.fn().mockResolvedValue(sub(85.96)),
    latest: vi.fn().mockResolvedValue(before(81.75)),
    confirm: vi.fn().mockResolvedValue(undefined),
    persist: vi.fn().mockResolvedValue('snap-1'),
    isProtected: vi.fn().mockResolvedValue(false),
    heldCorrection: vi.fn(async (id) => holds.get(id) ?? null),
    holdCorrection: vi.fn(async (id, figures) => { if (figures === null) holds.delete(id); else holds.set(id, figures); }),
    ...over,
  };
  return { deps, done };
}

describe('isFinalFigureDue', () => {
  it('is not due during the bidding window on the close day (the 19:30 scan belongs to the live job)', () => {
    expect(isFinalFigureDue(closeDayAt1935, '2026-12-07')).toBe(false);
  });
  it('is due on the close day the 19:30 scan', () => {
    expect(isFinalFigureDue(closeDayAt2005, '2026-12-07')).toBe(true);
  });
  it('is due the next morning and until two days after, not later', () => {
    expect(isFinalFigureDue(nextMorning, '2026-12-07')).toBe(true);
    expect(isFinalFigureDue(new Date('2026-12-09T05:00:00Z'), '2026-12-07')).toBe(true);
    expect(isFinalFigureDue(threeDaysLater, '2026-12-07')).toBe(false);
  });
  it('is never due before the close day', () => {
    expect(isFinalFigureDue(closeDayAt2005, '2026-12-08')).toBe(false);
  });
});

describe('runFinalSubscriptionPass', () => {
  it('writes the exchange final figure over the stale live one (Encube 81.75 -> 85.96)', async () => {
    const { deps, done } = makeDeps();
    const r = await runFinalSubscriptionPass(deps, closeDayAt2005);
    expect(deps.persist).toHaveBeenCalledWith('ipo-encube', expect.objectContaining({ totalSubscription: 85.96 }));
    expect(r.items).toEqual([expect.objectContaining({ outcome: 'WRITTEN', previousTotal: 81.75, finalTotal: 85.96, companyName: 'Encube Ethicals Ltd' })]);
    expect([...done].some((k) => k.endsWith(':ipo-encube'))).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it('close-day read is not final: the same evening reads once, and the next morning reads again and then stops', async () => {
    const { deps, done } = makeDeps();
    await runFinalSubscriptionPass(deps, closeDayAt2005);
    await runFinalSubscriptionPass(deps, new Date('2026-12-07T15:00:00Z'));
    expect(deps.fetchFinal).toHaveBeenCalledTimes(1);
    expect([...done]).toEqual(['close-day:ipo-encube']);
    (deps.latest as ReturnType<typeof vi.fn>).mockResolvedValue(after(85.96));
    await runFinalSubscriptionPass(deps, nextMorning);
    expect(deps.fetchFinal).toHaveBeenCalledTimes(2);
    expect([...done].sort()).toEqual(['close-day:ipo-encube', 'final:ipo-encube']);
    (deps.latest as ReturnType<typeof vi.fn>).mockResolvedValue(after(85.96, true, true));
    await runFinalSubscriptionPass(deps, new Date('2026-12-08T09:00:00Z'));
    expect(deps.fetchFinal).toHaveBeenCalledTimes(2);
  });

  it('a late revision the next morning is written (stored 85.00 at 18:35, exchange 85.96 next day)', async () => {
    const { deps } = makeDeps({ latest: vi.fn().mockResolvedValue(after(85.0)) });
    const r = await runFinalSubscriptionPass(deps, nextMorning);
    expect(r.items[0]).toMatchObject({ outcome: 'WRITTEN', previousTotal: 85.0, finalTotal: 85.96 });
  });

  it('skips silently when the attempt spacing has not elapsed', async () => {
    const { deps } = makeDeps({ claimAttempt: vi.fn().mockResolvedValue(0) });
    const r = await runFinalSubscriptionPass(deps, closeDayAt2005);
    expect(deps.fetchFinal).not.toHaveBeenCalled();
    expect(r.items).toEqual([]);
    expect(r.errors).toEqual([]);
  });

  it('writes nothing and makes no exchange call before the window opens', async () => {
    const { deps } = makeDeps();
    const r = await runFinalSubscriptionPass(deps, closeDayAt1935);
    expect(deps.fetchFinal).not.toHaveBeenCalled();
    expect(r.items[0].outcome).toBe('NOT_DUE');
  });

  it('marks done without a duplicate row when the stored figure already equals the final one', async () => {
    const { deps, done } = makeDeps({ latest: vi.fn().mockResolvedValue(after(85.96)) });
    const r = await runFinalSubscriptionPass(deps, nextMorning);
    expect(deps.persist).not.toHaveBeenCalled();
    expect(r.items[0].outcome).toBe('ALREADY_FINAL');
    expect([...done].some((k) => k.endsWith(':ipo-encube'))).toBe(true);
  });

  it('retries a missing exchange answer on later wakes, then gives up with a named error on the last attempt', async () => {
    const { deps } = makeDeps({ fetchFinal: vi.fn().mockResolvedValue(null) });
    let last = await runFinalSubscriptionPass(deps, closeDayAt2005);
    expect(last.errors).toEqual([]);
    for (let i = 1; i < FINAL_PASS_MAX_ATTEMPTS; i++) last = await runFinalSubscriptionPass(deps, nextMorning);
    expect(last.errors).toHaveLength(1);
    expect(last.errors[0]).toContain('Encube Ethicals Ltd (ipo-encube)');
    const after = await runFinalSubscriptionPass(deps, nextMorning);
    expect(after.items[0].outcome).toBe('ATTEMPTS_EXHAUSTED');
    expect(deps.fetchFinal).toHaveBeenCalledTimes(FINAL_PASS_MAX_ATTEMPTS);
    expect(deps.persist).not.toHaveBeenCalled();
    expect(deps.markDone).not.toHaveBeenCalled();
  });

  it('never writes over an admin-protected IPO and does not retry it', async () => {
    const { deps, done } = makeDeps({ isProtected: vi.fn().mockResolvedValue(true) });
    const r = await runFinalSubscriptionPass(deps, closeDayAt2005);
    expect(deps.fetchFinal).not.toHaveBeenCalled();
    expect(r.items[0].outcome).toBe('PROTECTED');
    expect([...done].some((k) => k.endsWith(':ipo-encube'))).toBe(true);
  });

  it('an unproven exchange may answer lower than a Chittorgarh fill, but not lower than an exchange figure', async () => {
    const lower = async (chittorgarhFill: boolean) => {
      const { deps } = makeDeps({
        loadCandidates: async () => [{ id: 'i', companyName: 'S Ltd', symbol: 'S', closeDate: '2026-12-07', unproven: true }],
        fetchFinal: async () => sub(80),
        latest: async () => ({ ...after(85), chittorgarhFill }),
      });
      const r = await runFinalSubscriptionPass(deps, new Date('2026-12-08T04:00:00Z'));
      return [r.items[0].outcome, vi.mocked(deps.persist).mock.calls.length];
    };
    expect(await lower(true)).toEqual(['WRITTEN', 1]);
    expect(await lower(false)).toEqual(['SUPPRESSED', 0]);
  });

  it('reports a declined write (snapshot guard) without marking done, and names the figures on the last attempt', async () => {
    const { deps, done } = makeDeps({ persist: vi.fn().mockResolvedValue(null) });
    let r = await runFinalSubscriptionPass(deps, closeDayAt2005);
    expect(r.items[0].outcome).toBe('SUPPRESSED');
    expect(done.size).toBe(0);
    for (let i = 1; i < FINAL_PASS_MAX_ATTEMPTS; i++) r = await runFinalSubscriptionPass(deps, nextMorning);
    expect(r.errors[0]).toContain('85.96');
  });

  it('keeps going after one IPO throws, and carries the underlying cause', async () => {
    const other: FinalPassCandidate = { ...ENCUBE, id: 'ipo-b', companyName: 'B Ltd', symbol: 'B' };
    const fetchFinal = vi.fn()
      .mockRejectedValueOnce(new Error('fetch failed', { cause: 'ECONNRESET' }))
      .mockResolvedValueOnce(sub(85.96));
    const { deps } = makeDeps({ loadCandidates: vi.fn().mockResolvedValue([ENCUBE, other]), fetchFinal });
    const r = await runFinalSubscriptionPass(deps, closeDayAt2005);
    expect(r.items.map((i) => i.outcome)).toEqual(['ERROR', 'WRITTEN']);
    expect(r.errors[0]).toContain('ECONNRESET');
  });

  it('asks the loader only for the window that can be due (close day back two days)', async () => {
    const { deps } = makeDeps();
    await runFinalSubscriptionPass(deps, closeDayAt2005);
    expect(deps.loadCandidates).toHaveBeenCalledWith('2026-11-07', '2026-12-07');
  });
});

// D54: the figure freezes at the exchange's final one after close, for SME and BSE-only IPOs too.
describe('loadCandidates', () => {
  const row = (id: string, segment: string, symbol: string | null, listingExchanges: string[] | null) =>
    ({ id, companyName: `${id} Ltd`, symbol, closeDate: '2026-12-07', segment, listingExchanges });
  const load = async (rows: unknown[], keys: Array<{ ipoId: string; keyValue: string }> = []) => {
    const answers = [rows, keys];
    let call = 0;
    const db = { select: () => ({ from: () => ({ where: async () => answers[call++] }) }) };
    const deps = buildFinalSubscriptionPassDeps({ db: db as never, redis: {} as never, fetchFinal: vi.fn(), latest: vi.fn(), confirm: vi.fn(), persist: vi.fn(), isProtected: vi.fn() });
    return deps.loadCandidates('2026-12-05', '2026-12-07');
  };

  it('reads mainboard from NSE as before, and an NSE SME too', async () => {
    const got = await load([row('m', 'MAINBOARD', 'MAIN', ['NSE', 'BSE']), row('s', 'SME', 'SMALL', ['NSE']), row('n', 'MAINBOARD', null, null)]);
    expect(got).toEqual([
      { id: 'm', companyName: 'm Ltd', symbol: 'MAIN', closeDate: '2026-12-07' },
      { id: 's', companyName: 's Ltd', symbol: 'SMALL', closeDate: '2026-12-07', unproven: true },
    ]);
  });

  it('reads a BSE-only IPO from BSE by its BSE issue number', async () => {
    const got = await load([row('b', 'SME', null, ['BSE'])], [{ ipoId: 'b', keyValue: '8163' }]);
    expect(got).toEqual([{ id: 'b', companyName: 'b Ltd', symbol: '', closeDate: '2026-12-07', bseIpoNo: 8163, unproven: true }]);
  });

  it('skips when the exchange or the issue number is not certain', async () => {
    const got = await load(
      [row('nokey', 'SME', 'X', ['BSE']), row('two', 'SME', null, ['BSE']), row('unknown', 'SME', 'Y', null)],
      [{ ipoId: 'two', keyValue: '1' }, { ipoId: 'two', keyValue: '2' }]
    );
    expect(got).toEqual([]);
  });
});

describe('final pass for SME and BSE-only IPOs', () => {
  const BSE_ONE: FinalPassCandidate = { id: 'ipo-b', companyName: 'Krishna Buildspace Limited', symbol: '', closeDate: '2026-12-07', bseIpoNo: 8163, unproven: true };

  it('fetches by BSE issue number, compares with the BSE figure and writes it', async () => {
    const { deps } = makeDeps({ loadCandidates: vi.fn().mockResolvedValue([BSE_ONE]) });
    const r = await runFinalSubscriptionPass(deps, closeDayAt2005);
    expect(deps.fetchFinal).toHaveBeenCalledWith(BSE_ONE);
    expect(deps.latest).toHaveBeenCalledWith(BSE_ONE);
    expect(r.items[0].outcome).toBe('WRITTEN');
  });

  // Review of PR 2087 (B1): BSE's answer for a closed issue is unproven, so it must fail safe.
  it.each([
    ['a zero total', sub(0), null],
    ['a zero total over a stored figure', sub(0), 1.5],
    ['a total below the stored one', sub(1.2), 1.5],
    ['a reading with no exchange time', { ...sub(2), exchangeTimed: undefined } as ScrapedSubscription, 1.5],
  ])('does not freeze %s as final', async (_name, fetched, previous) => {
    const { deps, done } = makeDeps({
      loadCandidates: vi.fn().mockResolvedValue([BSE_ONE]),
      fetchFinal: vi.fn().mockResolvedValue(fetched),
      latest: vi.fn().mockResolvedValue(previous === null ? null : after(previous)),
    });
    const r = await runFinalSubscriptionPass(deps, nextMorning);
    expect(r.items[0].outcome).toBe('SUPPRESSED');
    expect(deps.persist).not.toHaveBeenCalled();
    expect(done.size).toBe(0);
    expect(r.errors).toEqual([]);
  });

  it('never fails the live job when the unproven source has no answer', async () => {
    const { deps } = makeDeps({ loadCandidates: vi.fn().mockResolvedValue([BSE_ONE]), fetchFinal: vi.fn().mockResolvedValue(null) });
    let r = await runFinalSubscriptionPass(deps, nextMorning);
    for (let i = 1; i < FINAL_PASS_MAX_ATTEMPTS; i++) r = await runFinalSubscriptionPass(deps, nextMorning);
    expect(r.items[0].outcome).toBe('NOT_AVAILABLE');
    expect(r.errors).toEqual([]);
  });
});

describe('isSubscriptionWriteProtected (the real adapter logic; isFieldProtected returns a status object)', () => {
  const status = (isProtected: boolean) => ({ isProtected });
  it('is false when nothing is locked or protected, even though the status object is truthy', async () => {
    const protection = { isIPOLocked: vi.fn().mockResolvedValue(false), isFieldProtected: vi.fn().mockResolvedValue(status(false)) };
    expect(await isSubscriptionWriteProtected(protection, 'ipo-encube')).toBe(false);
    expect(protection.isFieldProtected).toHaveBeenCalledTimes(4);
  });
  it('is true for an IPO lock or any one protected headline field', async () => {
    expect(await isSubscriptionWriteProtected({ isIPOLocked: async () => true, isFieldProtected: vi.fn() }, 'x')).toBe(true);
    const protection = {
      isIPOLocked: async () => false,
      isFieldProtected: vi.fn(async (_i: string, _t: string, f: string) => status(f === 'niiSubscription')),
    };
    expect(await isSubscriptionWriteProtected(protection, 'x')).toBe(true);
  });
});

describe('buildFinalSubscriptionPassDeps once-only state', () => {
  function fakeRedis() {
    const store = new Map<string, string>();
    const counters = new Map<string, number>();
    return {
      store, counters,
      get: vi.fn(async (k: string) => store.get(k) ?? null),
      set: vi.fn(async (k: string, v: string) => { store.set(k, v); }),
      incr: vi.fn(async (k: string) => { const n = (counters.get(k) ?? 0) + 1; counters.set(k, n); return n; }),
      expire: vi.fn(async () => 1),
      setIfAbsent: vi.fn(async (k: string) => { if (store.has(k)) return false; store.set(k, '1'); return true; }),
    };
  }
  const ports = (redis: ReturnType<typeof fakeRedis>) => ({
    db: {} as never, redis, fetchFinal: vi.fn(), latest: vi.fn(), confirm: vi.fn(), persist: vi.fn(), isProtected: vi.fn(),
  });

  it('counts attempts per IPO, with a TTL on the first, and spaces them', async () => {
    const redis = fakeRedis();
    const deps = buildFinalSubscriptionPassDeps(ports(redis));
    expect(await deps.claimAttempt('a')).toBe(1);
    expect(redis.expire).toHaveBeenCalledTimes(1);
    expect(await deps.claimAttempt('a')).toBe(0); // inside the spacing
    expect(await deps.claimAttempt('b')).toBe(1); // another IPO is independent
    redis.store.delete(finalPassSpacingKey('a'));
    expect(await deps.claimAttempt('a')).toBe(2);
    expect(redis.expire).toHaveBeenCalledTimes(2);
  });

  it('gives an IPO whose attempts an older reader used up fresh attempts under the new reader', async () => {
    const redis = fakeRedis();
    redis.counters.set('subscription:final:attempts:a', 6); // reader 1 keyed the count by IPO alone
    const deps = buildFinalSubscriptionPassDeps(ports(redis));
    expect(await deps.claimAttempt('a')).toBe(1);
    expect(finalPassAttemptsKey('a')).toContain(`reader${FINAL_SUBSCRIPTION_READER_VERSION}`);
  });

  it('keeps done markers per stage and per IPO', async () => {
    const redis = fakeRedis();
    const deps = buildFinalSubscriptionPassDeps(ports(redis));
    await deps.markDone('a', 'close-day');
    expect(redis.set).toHaveBeenCalledWith(finalPassDoneKey('a', 'close-day'), expect.any(String), 'EX', 40 * 24 * 3600);
    expect(await deps.isDone('a', 'close-day')).toBe(true);
    expect(await deps.isDone('a', 'final')).toBe(false);
    expect(await deps.isDone('b', 'close-day')).toBe(false);
  });

  it('propagates a Redis failure so the IPO is reported as an error, with no exchange call', async () => {
    const redis = fakeRedis();
    redis.get.mockRejectedValue(new Error('redis down'));
    const deps = { ...buildFinalSubscriptionPassDeps(ports(redis)), loadCandidates: vi.fn().mockResolvedValue([ENCUBE]) };
    const r = await runFinalSubscriptionPass(deps, closeDayAt2005);
    expect(r.items[0].outcome).toBe('ERROR');
    expect(r.errors[0]).toContain('redis down');
  });
});

describe('a stored total without share counts (row E-fill-subscription-closed)', () => {
  it('writes the exchange reading with shares even when the total is unchanged', async () => {
    const { deps } = makeDeps({ latest: vi.fn().mockResolvedValue(after(85.96, false)), fetchFinal: vi.fn().mockResolvedValue({ ...sub(85.96), sharesOffered: 10 }) });
    const r = await runFinalSubscriptionPass(deps, nextMorning);
    expect(r.items[0].outcome).toBe('WRITTEN');
  });
});

// E-final-subscription-early: a reading is final only when taken after bidding closed and confirmed by a second one.
describe('which reading may be kept as final', () => {
  const twoWeeksLater = new Date('2026-12-20T05:00:00Z');
  const preClose = (total: number) => ({ ...sub(total), timestamp: '2026-12-07T09:00:00.000Z' }) as ScrapedSubscription;

  it('a figure written over a different stored one is not final until a read on a later day agrees', async () => {
    const { deps, done } = makeDeps({ latest: vi.fn().mockResolvedValue(after(85.0)) });
    await runFinalSubscriptionPass(deps, nextMorning);
    expect(done.size).toBe(0);
    (deps.latest as ReturnType<typeof vi.fn>).mockResolvedValue(after(85.96));
    await runFinalSubscriptionPass(deps, nextMorning);
    expect(done.size).toBe(0);
    const r = await runFinalSubscriptionPass(deps, new Date('2026-12-09T03:30:00Z'));
    expect(r.items[0].outcome).toBe('ALREADY_FINAL');
    expect([...done]).toEqual(['final:ipo-encube']);
    expect(deps.confirm).toHaveBeenCalledWith(ENCUBE, 'snap-0');
  });

  it('two readings the same evening do not record the figure as confirmed', async () => {
    const { deps } = makeDeps({ latest: vi.fn().mockResolvedValue(after(85.96)) });
    const r = await runFinalSubscriptionPass(deps, closeDayAt2005);
    expect(r.items[0].outcome).toBe('ALREADY_FINAL');
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it('a figure marked done by the old rule but never recorded as confirmed is read again', async () => {
    const { deps, done } = makeDeps({ latest: vi.fn().mockResolvedValue(after(85.96)) });
    done.add('final:ipo-encube');
    await runFinalSubscriptionPass(deps, nextMorning);
    expect(deps.confirm).toHaveBeenCalledWith(ENCUBE, 'snap-0');
  });

  it('an equal total whose stored reading is from before the close is written again, not called final', async () => {
    const { deps, done } = makeDeps({ latest: vi.fn().mockResolvedValue(before(85.96)) });
    const r = await runFinalSubscriptionPass(deps, nextMorning);
    expect(r.items[0].outcome).toBe('WRITTEN');
    expect(done.size).toBe(0);
  });

  it('an exchange answer timed before the close is never final, even when it agrees with the stored one', async () => {
    const { deps, done } = makeDeps({ fetchFinal: vi.fn().mockResolvedValue(preClose(81.75)) });
    const r = await runFinalSubscriptionPass(deps, nextMorning);
    expect(r.items[0].outcome).toBe('SUPPRESSED');
    expect(deps.persist).not.toHaveBeenCalled();
    expect(done.size).toBe(0);
  });

  it('asks again after the two-day window while the stored reading is from before the close, even if marked done', async () => {
    const { deps, done } = makeDeps({ latest: vi.fn().mockResolvedValue(before(2.35)) });
    done.add('final:ipo-encube'); // marked by the old rule
    const r = await runFinalSubscriptionPass(deps, twoWeeksLater);
    expect(deps.loadCandidates).toHaveBeenCalledWith('2026-11-20', '2026-12-20');
    expect(r.items[0]).toMatchObject({ outcome: 'WRITTEN', previousTotal: 2.35 });
  });

  it('a late read never fails the live job, and a confirmed figure is not asked for again', async () => {
    const late = makeDeps({ latest: vi.fn().mockResolvedValue(before(2.35)), fetchFinal: vi.fn().mockResolvedValue(null), claimAttempt: vi.fn(async () => FINAL_PASS_MAX_ATTEMPTS) });
    expect((await runFinalSubscriptionPass(late.deps, twoWeeksLater)).errors).toEqual([]);
    expect(late.deps.fetchFinal).toHaveBeenCalled();
    const settled = makeDeps({ latest: vi.fn().mockResolvedValue(after(85.96, true, true)) });
    settled.done.add('final:ipo-encube');
    await runFinalSubscriptionPass(settled.deps, twoWeeksLater);
    expect(settled.deps.fetchFinal).not.toHaveBeenCalled();
  });
});

// Row E-nii-includes-market-maker-stored, tester faults F1 and F2 on PR 2407.
describe('a corrected category needs two agreeing readings', () => {
  const stored = (over: Partial<StoredReading> = {}): StoredReading => ({ ...after(1.11, true, true), counts: { niiSubscription: '3.66', qibSubscription: '1.01', retailSubscription: '0.24', totalSharesBid: 100 }, ...over });
  const answer = (nii: number, qib = 1.01): ScrapedSubscription => ({ ...sub(1.11), niiSubscription: nii, qibSubscription: qib, retailSubscription: 0.24 });
  const nextDay = new Date('2026-12-09T03:30:00Z');

  it('leaves a confirmed figure in place on one differing reading', async () => {
    const { deps, done } = makeDeps({ latest: vi.fn().mockResolvedValue(stored()), fetchFinal: vi.fn().mockResolvedValue(answer(4.18)) });
    const r = await runFinalSubscriptionPass(deps, nextMorning);
    expect(r.items[0].outcome).toBe('SUPPRESSED');
    expect(deps.persist).not.toHaveBeenCalled();
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(done.size).toBe(0);
  });

  it('writes and confirms it when the next reading says the same', async () => {
    const { deps } = makeDeps({ latest: vi.fn().mockResolvedValue(stored()), fetchFinal: vi.fn().mockResolvedValue(answer(4.18)) });
    await runFinalSubscriptionPass(deps, nextMorning);
    const r = await runFinalSubscriptionPass(deps, nextDay);
    expect(r.items[0].outcome).toBe('WRITTEN');
    expect(deps.persist).toHaveBeenCalledTimes(1);
    expect(deps.confirm).toHaveBeenCalledWith(ENCUBE, 'snap-1');
  });

  it('forgets the differing reading once a reading agrees with the stored one again', async () => {
    const fetchFinal = vi.fn().mockResolvedValueOnce(answer(4.18)).mockResolvedValueOnce(answer(3.66)).mockResolvedValueOnce(answer(4.18));
    const { deps, done } = makeDeps({ latest: vi.fn().mockResolvedValue(stored()), fetchFinal });
    await runFinalSubscriptionPass(deps, nextMorning);
    await runFinalSubscriptionPass(deps, nextMorning);
    done.clear();
    const r = await runFinalSubscriptionPass(deps, nextDay);
    expect(r.items[0].outcome).toBe('SUPPRESSED');
    expect(deps.persist).not.toHaveBeenCalled();
  });

  it.each([1.005, 1.0050000001])('reads %s as the stored 1.01 (the column rounds half up)', async (qib) => {
    const { deps } = makeDeps({ latest: vi.fn().mockResolvedValue(stored()), fetchFinal: vi.fn().mockResolvedValue(answer(3.66, qib)) });
    const r = await runFinalSubscriptionPass(deps, nextMorning);
    expect(r.items[0].outcome).toBe('ALREADY_FINAL');
    expect(deps.persist).not.toHaveBeenCalled();
  });

  it('reads a total of 1.005 as the stored 1.01, also on a source held to strict checks', async () => {
    const { deps } = makeDeps({
      loadCandidates: vi.fn().mockResolvedValue([{ ...ENCUBE, unproven: true }]),
      latest: vi.fn().mockResolvedValue(stored({ total: 1.01, confirmed: false })),
      fetchFinal: vi.fn().mockResolvedValue({ ...answer(3.66), totalSubscription: 1.005 }),
    });
    const r = await runFinalSubscriptionPass(deps, nextMorning);
    expect(r.items[0].outcome).toBe('ALREADY_FINAL');
  });
});
