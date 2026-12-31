import { describe, it, expect, vi } from 'vitest';
import {
  runFinalSubscriptionPass,
  buildFinalSubscriptionPassDeps,
  finalPassAttemptsKey,
  type FinalPassDeps,
  type FinalPassCandidate,
  type StoredReading,
} from '../../src/scheduler/final-subscription-pass.js';
import type { ScrapedSubscription } from '../../src/utils/validators.js';

// Requirement 1.28. Real case: Apar, BSE answers 9.4248 where 9.44 is stored. Nothing here names a company in code.
const SME: FinalPassCandidate = { id: 'ipo-a', companyName: 'A Ltd', symbol: '', bseIpoNo: 1, closeDate: '2026-12-07', unproven: true };
const day = (n: number, hourUtc = 4) => new Date(Date.UTC(2026, 11, 7 + n, hourUtc));
const answer = (total: number, over: Partial<ScrapedSubscription> = {}): ScrapedSubscription =>
  ({ ipoCompanyName: 'A Ltd', totalSubscription: total, qibSubscription: 1, niiSubscription: 11.85, retailSubscription: 2, sharesOffered: 1000, totalSharesBid: 9425, timestamp: '2026-12-07T13:30:00.000Z', exchangeTimed: true, ...over }) as ScrapedSubscription;
const row = (total: number, over: Partial<StoredReading> = {}): StoredReading => ({ id: 'snap-0', total, at: '2026-12-07T13:30:00.000Z', hasShares: false, confirmed: false, counts: { qibSubscription: '1.00', niiSubscription: '11.85', retailSubscription: '2.00' }, ...over });

function setup(stored: StoredReading, answers: ScrapedSubscription[]) {
  const holds = new Map<string, string>();
  const done = new Set<string>();
  const fetchFinal = vi.fn();
  for (const a of answers) fetchFinal.mockResolvedValueOnce(a);
  const deps: FinalPassDeps = {
    loadCandidates: async () => [SME],
    isDone: async (id, stage) => done.has(`${stage}:${id}`),
    markDone: async (id, stage) => { done.add(`${stage}:${id}`); },
    claimAttempt: async () => 1,
    fetchFinal,
    latest: async () => stored,
    confirm: vi.fn(async () => undefined),
    heldCorrection: async (id) => holds.get(id) ?? null,
    holdCorrection: async (id, v) => { if (v === null) holds.delete(id); else holds.set(id, v); },
    persist: vi.fn(async () => 'snap-1'),
    isProtected: async () => false,
  };
  const run = async (...at: Date[]) => {
    const out = [];
    for (const when of at) out.push((await runFinalSubscriptionPass(deps, when)).items[0]?.outcome);
    return out;
  };
  return { deps, run, done };
}

describe('a lower total after closing (requirement 1.28)', () => {
  it('replaces the stored one, marked final, when a later day repeats it, shares included', async () => {
    const low = answer(9.4248);
    const { deps, run } = setup(row(9.44), [low, low]);
    expect(await run(day(1), day(2))).toEqual(['SUPPRESSED', 'WRITTEN']);
    expect(deps.persist).toHaveBeenCalledWith('ipo-a', expect.objectContaining({ totalSubscription: 9.4248, sharesOffered: 1000, totalSharesBid: 9425 }), { lowerRepeatedAfterClose: true });
    expect(deps.confirm).toHaveBeenCalledWith(SME, 'snap-1');
  });

  it('counts a reading taken the evening of the close day as the first of the two', async () => {
    const low = answer(9.4248);
    const { run } = setup(row(9.44), [low, low]);
    expect(await run(day(0, 14), day(1))).toEqual(['SUPPRESSED', 'WRITTEN']);
  });

  it('changes nothing on one low reading', async () => {
    const { deps, run, done } = setup(row(9.44), [answer(9.4248)]);
    await run(day(1));
    expect(deps.persist).not.toHaveBeenCalled();
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(done.size).toBe(0);
  });

  it('refuses a second reading on the same day', async () => {
    const low = answer(9.4248);
    const { deps, run } = setup(row(9.44), [low, low, low]);
    expect(await run(day(1, 3), day(1, 5), day(1, 9))).toEqual(['SUPPRESSED', 'SUPPRESSED', 'SUPPRESSED']);
    expect(deps.persist).not.toHaveBeenCalled();
  });

  it.each([
    ['the stored figure again', answer(9.44)],
    ['another lower total', answer(9.3)],
    ['the same total with another category', answer(9.4248, { niiSubscription: 15.65 })],
  ])('starts over after %s in between', async (_name, between) => {
    const low = answer(9.4248);
    const { deps, run } = setup(row(9.44), [low, between, low]);
    await run(day(1, 3), day(1, 5), day(2));
    expect(vi.mocked(deps.persist).mock.calls.filter((c) => c[1].totalSubscription === 9.4248)).toEqual([]);
  });

  it('holds a mainboard NSE answer to the same rule', async () => {
    const low = answer(9.4248, { coverage: 'CONSOLIDATED' });
    const { deps, run } = setup(row(9.44), [low, low]);
    deps.loadCandidates = async () => [{ id: 'ipo-a', companyName: 'A Ltd', symbol: 'A', closeDate: '2026-12-07' }];
    expect(await run(day(1), day(2))).toEqual(['SUPPRESSED', 'WRITTEN']);
  });

  it('never takes a category off the page for a lower total', async () => {
    const low = answer(9.4248, { niiSubscription: undefined });
    const { deps, run } = setup(row(9.44), [low, low]);
    await run(day(1), day(2));
    expect(deps.persist).not.toHaveBeenCalled();
  });
});

describe('a blank category of a final row (requirement 1.28)', () => {
  const final = row(9.44, { confirmed: true, hasShares: false, counts: { qibSubscription: '1.00', niiSubscription: null, retailSubscription: '2.00' } });

  it('is not filled on one reading', async () => {
    const { deps, run } = setup(final, [answer(9.44)]);
    await run(day(3));
    expect(deps.persist).not.toHaveBeenCalled();
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it('is filled as final when a later day repeats it', async () => {
    const { deps, run } = setup(final, [answer(9.44), answer(9.44)]);
    expect(await run(day(3), day(4))).toEqual(['SUPPRESSED', 'WRITTEN']);
    expect(deps.confirm).toHaveBeenCalledWith(SME, 'snap-1');
  });
});

// bNII and sNII are categories on the page too (row E-held-reading-not-cleared).
describe.each(['bNIISubscription', 'sNIISubscription'] as const)('a blank %s of a final row (requirement 1.28)', (cat) => {
  const mainboard = (figure: number) => answer(9.44, { [cat]: figure });
  const final = () => row(9.44, { confirmed: true });

  it('is not filled on one reading', async () => {
    const { deps, run } = setup(final(), [mainboard(14.2)]);
    await run(day(3));
    expect(deps.persist).not.toHaveBeenCalled();
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it('is filled as final when a later day repeats it', async () => {
    const { deps, run } = setup(final(), [mainboard(14.2), mainboard(14.2)]);
    expect(await run(day(3), day(4))).toEqual(['SUPPRESSED', 'WRITTEN']);
    expect(deps.confirm).toHaveBeenCalledWith(SME, 'snap-1');
  });

  it('waits again when the later reading states another figure for it', async () => {
    const { deps, run } = setup(final(), [mainboard(14.2), mainboard(17.9)]);
    await run(day(3), day(4));
    expect(deps.persist).not.toHaveBeenCalled();
    expect(deps.confirm).not.toHaveBeenCalled();
  });
});

// Review R-E-held-reading-not-cleared-1 (B1, W1, W2): a proven final category is never blanked.
describe('a category of a final row is never blanked or changed by too little', () => {
  const counts = { qibSubscription: '1.00', niiSubscription: '11.85', retailSubscription: '2.00', sNIISubscription: '14.20' };
  const final = () => row(9.44, { confirmed: true, counts });
  const stated = { sNIISubscription: 14.2 } as Partial<ScrapedSubscription>;

  it.each([
    ['NII', { ...stated, niiSubscription: undefined }],
    ['retail', { ...stated, retailSubscription: undefined }],
    ['sNII', {}],
  ])('keeps it when two days of readings lack %s', async (_name, over) => {
    const a = answer(9.44, { bNIISubscription: 14.2, ...over } as Partial<ScrapedSubscription>);
    const { deps, run } = setup(final(), [a, a]);
    await run(day(3), day(4));
    expect(deps.persist).not.toHaveBeenCalled();
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it('is not changed by one reading that also adds share counts', async () => {
    const { deps, run } = setup(final(), [answer(9.44, { sNIISubscription: 17.9 } as Partial<ScrapedSubscription>)]);
    await run(day(3));
    expect(deps.persist).not.toHaveBeenCalled();
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it('still lets the write rules blank bNII and sNII on purpose (OD-277)', async () => {
    const a = answer(9.44, stated);
    const { deps, run } = setup(final(), [a]);
    deps.asStored = async (_c, f) => ({ ...f, sNIISubscription: undefined });
    await run(day(3));
    expect(deps.persist).toHaveBeenCalled();
  });
});

describe('a protected IPO drops the reading that was waiting', () => {
  it('does not count a reading held before the lock as the first of two after it', async () => {
    const low = answer(9.4248);
    const { deps, run, done } = setup(row(9.44), [low, low]);
    let locked = false;
    deps.isProtected = async () => locked;
    await run(day(1));
    locked = true;
    await run(day(2));
    locked = false;
    done.clear();
    expect(await run(day(3))).toEqual(['SUPPRESSED']);
    expect(deps.persist).not.toHaveBeenCalled();
  });
});

describe('two readings of one day never make a figure final', () => {
  it('waits for a later day after writing a figure in the morning', async () => {
    let stored = row(9.0);
    const a = answer(9.44, { sharesOffered: undefined, totalSharesBid: undefined });
    const { deps, run } = setup(stored, [a, a, a]);
    deps.latest = async () => stored;
    expect(await run(day(1, 3))).toEqual(['WRITTEN']);
    stored = row(9.44);
    expect(await run(day(1, 5))).toEqual(['SUPPRESSED']);
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(await run(day(2))).toEqual(['ALREADY_FINAL']);
  });
});

// Review finding B1 on PR 2417: A, B, A must not confirm A, on one day or with B on the first of two.
describe('a different reading in between restarts the wait for the stored figure too', () => {
  const a = answer(9.44, { sharesOffered: undefined, totalSharesBid: undefined });
  const b = answer(9.42);
  const written = async (second: Date, third: Date) => {
    const { deps, run } = setup(row(9.0), [a, b, a, a]);
    await run(day(1, 3));
    deps.latest = async () => row(9.44);
    await run(second, third);
    return { deps, run };
  };

  it('does not confirm A, B, A on one day, and does on the next', async () => {
    const { deps, run } = await written(day(1, 5), day(1, 7));
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(await run(day(2))).toEqual(['ALREADY_FINAL']);
  });

  it('does not confirm A day 1, B day 1, A day 2', async () => {
    const { deps, run } = await written(day(1, 5), day(2));
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(await run(day(3))).toEqual(['ALREADY_FINAL']);
  });

  it('a refused different reading restarts the wait for a lower total', async () => {
    const low = answer(9.4248);
    const { deps, run } = setup(row(9.44), [low, answer(9.3, { niiSubscription: undefined }), low]);
    await run(day(1, 3), day(1, 5), day(2));
    expect(deps.persist).not.toHaveBeenCalled();
  });
});

describe('an IPO whose tries are used up', () => {
  const claims = async (at: Date) => {
    const { deps, run } = setup(row(9.44), [answer(9.44)]);
    const claim = vi.fn(async () => 1);
    deps.claimAttempt = claim;
    await run(at);
    return claim.mock.calls[0];
  };

  it('gets a new count each IST day up to 7 days after the close', async () => {
    expect(await claims(day(7))).toEqual(['ipo-a', '2026-12-14']);
    expect(await claims(day(8))).toEqual(['ipo-a', undefined]);
  });

  it('keeps that day’s count under its own Redis key', async () => {
    const redis = { setIfAbsent: vi.fn(async () => true), incr: vi.fn(async () => 1), expire: vi.fn(), get: vi.fn(), set: vi.fn() };
    const deps = buildFinalSubscriptionPassDeps({ db: {} as never, redis, fetchFinal: vi.fn(), latest: vi.fn(), confirm: vi.fn(), persist: vi.fn(), isProtected: vi.fn() });
    await deps.claimAttempt('ipo-a', '2026-12-14');
    expect(redis.incr).toHaveBeenCalledWith(finalPassAttemptsKey('ipo-a', '2026-12-14'));
    expect(finalPassAttemptsKey('ipo-a', '2026-12-14')).not.toBe(finalPassAttemptsKey('ipo-a'));
  });
});

// NSE SME: the exchange states share counts per category and no multiples (row E-held-reading-not-cleared).
describe('a category stated by shares bid alone, without a multiple (requirement 1.28)', () => {
  const bids = { qibSharesBid: 100, niiSharesBid: 200, bNiiSharesBid: 150, sNiiSharesBid: 50, retailSharesBid: 300 };
  const noNII = { niiSharesBid: undefined, bNiiSharesBid: undefined, sNiiSharesBid: undefined };
  const countsOnly = { qibSubscription: undefined, niiSubscription: undefined, retailSubscription: undefined };
  const sme = (total: number, over: Partial<ScrapedSubscription> = {}) => answer(total, { ...countsOnly, ...bids, ...over });
  const stored = (over: Record<string, unknown> = {}) =>
    row(9.44, { confirmed: true, hasShares: true, counts: { sharesOffered: 1000, totalSharesBid: 9425, ...bids, ...over } });
  const noStoredNII = () => stored({ niiSharesBid: null, bNiiSharesBid: null, sNiiSharesBid: null });

  it('does not fill a blank one from one reading', async () => {
    const { deps, run } = setup(noStoredNII(), [sme(9.44)]);
    await run(day(3));
    expect(deps.persist).not.toHaveBeenCalled();
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it('fills it as final when a later day repeats it', async () => {
    const { deps, run } = setup(noStoredNII(), [sme(9.44), sme(9.44)]);
    expect(await run(day(3), day(4))).toEqual(['SUPPRESSED', 'WRITTEN']);
    expect(deps.confirm).toHaveBeenCalledWith(SME, 'snap-1');
  });

  it('waits again when the later reading states other shares for it', async () => {
    const { deps, run } = setup(noStoredNII(), [sme(9.44), sme(9.44, { niiSharesBid: 210 })]);
    await run(day(3), day(4));
    expect(deps.persist).not.toHaveBeenCalled();
  });

  it('never blanks a stored one for a lower total, however often repeated', async () => {
    const low = sme(9.4248, noNII);
    const { deps, run } = setup(stored(), [low, low]);
    await run(day(1), day(2));
    expect(deps.persist).not.toHaveBeenCalled();
  });

  it('never blanks a stored one for another category that changed', async () => {
    const a = sme(9.44, { ...noNII, retailSharesBid: 310 });
    const { deps, run } = setup({ ...stored(), confirmed: false }, [a, a]);
    await run(day(1), day(2));
    expect(deps.persist).not.toHaveBeenCalled();
  });

  it.each(['retailSharesBid', 'sNiiSharesBid'] as const)('replaces a changed %s only when a later day repeats it', async (key) => {
    const a = sme(9.44, { [key]: 999 });
    const { deps, run } = setup(stored(), [a, a]);
    expect(await run(day(3), day(4))).toEqual(['SUPPRESSED', 'WRITTEN']);
    expect(deps.persist).toHaveBeenCalledTimes(1);
  });

  it('keeps the stored figure when the changed reading is followed by the stored one', async () => {
    const { deps, run } = setup(stored(), [sme(9.44, { retailSharesBid: 999 }), sme(9.44)]);
    await run(day(3), day(4));
    expect(deps.persist).not.toHaveBeenCalled();
  });
});

// Oswal Cables and Transline Technologies, 31 Dec 2026 00:05 IST (run 52895167842): NSE's last total was the same
// to two decimals and a category differed; both were held because Chittorgarh had marked the 18:03 reading final.
// The totals are the real ones; which category moved is not in the log, retail by 0.01 stands for it.
describe.each([
  ['Oswal Cables', 5.891307178179525, 5.892119380502961, { qibSubscription: '1.44', niiSubscription: '14.01', retailSubscription: '4.89' }],
  ['Transline Technologies', 12.199645, 12.200707778772813, { qibSubscription: '1.64', niiSubscription: '36.42', retailSubscription: '7.85' }],
])('%s: the last answer after closing, a category differing (E-final-pass-gaps-30dec)', (_name, at1803, last, counts) => {
  const moved = { qibSubscription: Number(counts.qibSubscription), niiSubscription: Number(counts.niiSubscription), retailSubscription: Number(counts.retailSubscription) + 0.01 };

  it('is written at once over a reading not yet confirmed, and not confirmed by that one answer', async () => {
    const { deps, run } = setup(row(at1803, { counts }), [answer(last, moved)]);
    expect(await run(day(1))).toEqual(['WRITTEN']);
    expect(deps.persist).toHaveBeenCalledOnce();
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it('waits for a later day over a reading already marked final', async () => {
    const { deps, run } = setup(row(at1803, { counts, confirmed: true }), [answer(last, moved)]);
    expect(await run(day(1))).toEqual(['SUPPRESSED']);
    expect(deps.persist).not.toHaveBeenCalled();
  });
});

describe('a higher total over a final figure (case table of E-final-pass-gaps-30dec)', () => {
  it('is written at once and left unconfirmed', async () => {
    const { deps, run } = setup(row(9.44, { confirmed: true }), [answer(9.51)]);
    expect(await run(day(1))).toEqual(['WRITTEN']);
    expect(deps.confirm).not.toHaveBeenCalled();
  });
});
