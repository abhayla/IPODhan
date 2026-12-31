/**
 * Item 7 S5 (spec §2.1 "Post-listing price", OD-29, OD-54). The job's decisions and its exact
 * call counts per run (T-568), plus the narrow writes `writePostListingPrice` (exact columns,
 * OD-73 no-op, forward-only as-of) and `writePostListingState` (the cached NSE series).
 * Delisting detection is split out of this PR (owner decision 2026-09-24; #983) — a run with
 * no price simply writes nothing and is logged with its cause.
 */
import { describe, it, expect } from 'vitest';
import {
  runPostListingPriceJob,
  isPriceJobWindowIST,
  isCloseReadIST,
  istDateDaysBefore,
  decidePriceJobExit,
  type PriceCandidate,
  type PriceJobDeps,
  type PriceStatePatch,
} from '../../../src/scheduler/post-listing-price';
import {
  writePostListingPrice,
  writePostListingState,
  POST_LISTING_PRICE_COLUMNS,
} from '../../../src/services/data-persister';
import { createPacer, type QuoteOutcome } from '../../../src/scrapers/post-listing-quote';
import { PRICE_LOCK_RESOURCE, PRICE_LOCK_TTL_MS, PRICE_JOB_DEADLINE_MS } from '../../../src/scheduler/post-listing-price-wake';

// 12:15 IST on Thursday 2026-09-24.
const NOW = new Date('2026-09-24T06:45:00Z');

const cand = (over: Partial<PriceCandidate>): PriceCandidate => ({
  id: over.id ?? `id-${over.companyName}`,
  companyName: 'X Ltd',
  symbol: 'X',
  segment: 'MAINBOARD',
  isin: null,
  listingDate: '2026-09-17',
  currentPrice: null,
  currentPriceUpdatedAt: null,
  status: 'LISTED',
  nseSeries: null,
  ...over,
});

const price = (exchange: 'NSE' | 'BSE', p: number, calls = 1, series?: string): QuoteOutcome => ({
  kind: 'price', exchange, price: p, asOf: new Date('2026-09-24T06:43:42Z'), asOfText: '24-Sep-2026 12:13:42', calls,
  ...(series ? { series } : {}),
});
const none = (exchange: 'NSE' | 'BSE', calls: number): QuoteOutcome => ({ kind: 'no-symbol', exchange, detail: 'none', calls });
const refused = (exchange: 'NSE' | 'BSE', detail = 'Access Denied page'): QuoteOutcome => ({ kind: 'refused', exchange, detail, calls: 1 });

function baseHarness(candidates: PriceCandidate[], nse: Record<string, QuoteOutcome>, bse: Record<string, QuoteOutcome>, scrips: Record<string, string> = {}) {
  const calls = { nse: [] as Array<[string, string | null]>, bse: [] as string[], bseList: 0 };
  const prices: Array<{ id: string; exchange: string; price: number }> = [];
  const states: Array<{ id: string } & PriceStatePatch> = [];
  const attempts: Array<{ id: string; at: number }> = [];
  const deps: PriceJobDeps = {
    now: NOW,
    candidates,
    readNse: async (s, _seg, cached) => { calls.nse.push([s, cached]); return nse[s]; },
    readBse: async (code) => { calls.bse.push(code); return bse[code]; },
    // #983: a real active list is ~5,047 scrips; a short one is a truncated fetch, so the fake is padded.
    loadBseScrips: async () => { calls.bseList++; return new Map([...Object.entries(scrips), ...Array.from({ length: 5047 }, (_, i) => [`PAD${i}`, `P${i}`] as [string, string])]); },
    writePrice: async (c, q) => { prices.push({ id: c.id, exchange: q.exchange, price: q.price }); return 'updated'; },
    writeState: async (c, patch) => { states.push({ id: c.id, ...patch }); },
    writeAttempt: async (c, at) => { attempts.push({ id: c.id, at: at.getTime() }); },
    log: () => {},
  };
  return { deps, calls, prices, states, attempts };
}

const harness = baseHarness;

describe('runPostListingPriceJob', () => {
  it('NSE answers: NSE wins, BSE and the BSE list are never called (1 NSE read, 0 BSE, 0 list); the working series is cached', async () => {
    const h = harness([cand({ companyName: 'Hero', symbol: 'HEROMOTORS', isin: 'INE012G01022' })], { HEROMOTORS: price('NSE', 117.31, 1, 'EQ') }, {});
    const s = await runPostListingPriceJob(h.deps);
    expect(h.prices).toEqual([{ id: 'id-Hero', exchange: 'NSE', price: 117.31 }]);
    expect(s.calls).toEqual({ nse: 1, bse: 0, bseList: 0, total: 1 });
    expect(h.states).toEqual([{ id: 'id-Hero', nseSeries: 'EQ' }]);
  });

  it('the cached series is passed to the NSE read, and an unchanged series writes no state', async () => {
    const h = harness([cand({ companyName: 'Vinod', symbol: 'VINOD', segment: 'SME', nseSeries: 'ST' })], { VINOD: price('NSE', 69.25, 1, 'ST') }, {});
    const s = await runPostListingPriceJob(h.deps);
    expect(h.calls.nse).toEqual([['VINOD', 'ST']]);
    expect(s.calls.total).toBe(1);
    expect(h.states).toEqual([]);
  });

  it('NSE has no such symbol, BSE answers: BSE price written; the BSE list is fetched ONCE for the whole run', async () => {
    const cs = [
      cand({ companyName: 'A', symbol: 'AAA', isin: 'INE000000001' }),
      cand({ companyName: 'B', symbol: 'BBB', isin: 'INE000000002' }),
    ];
    const h = harness(cs, { AAA: none('NSE', 4), BBB: none('NSE', 4) }, { '500001': price('BSE', 10), '500002': price('BSE', 20) }, { INE000000001: '500001', INE000000002: '500002' });
    const s = await runPostListingPriceJob(h.deps);
    expect(h.prices.map((p) => [p.exchange, p.price])).toEqual([['BSE', 10], ['BSE', 20]]);
    expect(s.calls).toEqual({ nse: 8, bse: 2, bseList: 1, total: 11 });
  });

  it('a no-such-symbol answer from both exchanges writes nothing and is logged as no price, never counted', async () => {
    const c = cand({ companyName: 'Gone', symbol: 'GONE', isin: 'INE000000009' });
    const h = harness([c], { GONE: none('NSE', 4) }, {});
    const logs: string[] = [];
    const s = await runPostListingPriceJob({ ...h.deps, log: (line) => logs.push(line) });
    expect(h.states).toEqual([]);
    expect(s.noPrice).toEqual(['Gone']);
    expect(logs.join(' | ')).toMatch(/no price this run/);
  });

  for (const [label, outcome] of [
    ['an HTML 200 page', refused('NSE', 'series EQ: HTTP 200 with a non-JSON body (14000 bytes)')],
    ['an empty {} body', refused('NSE', 'series EQ: HTTP 200 JSON with no equityResponse ({})')],
    ['a 403', refused('NSE', 'series EQ: HTTP 403: Access Denied')],
    ['a 5xx', refused('NSE', 'series EQ: HTTP 503: Service Unavailable')],
    ['a timeout', refused('NSE', 'network: The operation was aborted due to timeout')],
  ] as const) {
    it(`an NSE outage (${label}) writes nothing and is reported as refused (an outage), not as no-price`, async () => {
      const c = cand({ companyName: 'Outage', symbol: 'OUT', isin: 'INE000000007' });
      const h = harness([c], { OUT: outcome }, {});
      const s = await runPostListingPriceJob(h.deps);
      expect(h.states).toEqual([]);
      expect(s.refused).toEqual(['Outage']);
    });
  }

  it('a BSE outage (NSE no-symbol, BSE refused) is reported as refused, never as no-price', async () => {
    const c = cand({ companyName: 'BseDown', symbol: 'BD', isin: 'INE000000013' });
    const h = harness([c], { BD: none('NSE', 4) }, { '500013': refused('BSE', 'non-JSON body (14000 bytes)') }, { INE000000013: '500013' });
    const s = await runPostListingPriceJob(h.deps);
    expect(s.refused).toEqual(['BseDown']);
    expect(h.states).toEqual([]);
  });

  it('no ISIN: BSE cannot be asked, so NSE no-such-symbol writes nothing and is logged as no-price', async () => {
    const c = cand({ companyName: 'BseOnly', symbol: 'BSEONLY', segment: 'SME', isin: null });
    const h = harness([c], { BSEONLY: none('NSE', 4) }, {});
    const s = await runPostListingPriceJob(h.deps);
    expect(s.noPrice).toEqual(['BseOnly']);
    expect(s.calls.bseList).toBe(0);
  });

  it('no NSE symbol: neither exchange has an answer, logged as no-price', async () => {
    const c = cand({ companyName: 'NoSym', symbol: null, isin: 'INE000000014' });
    const h = harness([c], {}, {}, {});
    const s = await runPostListingPriceJob(h.deps);
    expect(s.noPrice).toEqual(['NoSym']);
    expect(h.states).toEqual([]);
  });

  it('a STALE price on a mid-window row writes no state', async () => {
    const c = cand({ companyName: 'Mid', symbol: 'MID', nseSeries: 'EQ' });
    const h = harness([c], { MID: price('NSE', 9, 1, 'EQ') }, {});
    const s = await runPostListingPriceJob({ ...h.deps, writePrice: async () => 'stale' });
    expect(h.states).toEqual([]);
    expect(s.stale).toEqual(['Mid']);
  });

  it('past the run deadline no new IPO is started; the rest are named as not reached', async () => {
    const cs = [cand({ companyName: 'First', symbol: 'F1' }), cand({ companyName: 'Second', symbol: 'F2' })];
    const h = harness(cs, { F1: price('NSE', 1, 1, 'EQ'), F2: price('NSE', 2, 1, 'EQ') }, {});
    let t = 0;
    const s = await runPostListingPriceJob({ ...h.deps, deadlineAt: 100, clock: () => (t += 60) });
    expect(h.calls.nse.map(([sym]) => sym)).toEqual(['F1']);
    expect(s.notReached).toEqual(['Second']);
  });
});

// #1310 (listed-rotation-stall, 2nd write path). RCA: `selectPriceCandidates` ordered by
// `currentPriceUpdatedAt`, which a never-priceable row NEVER gets, so it pinned the front of
// the ASC-NULLS-FIRST queue forever and starved every priceable row behind it inside the
// job's 3-minute deadline. The fix stamps `priceLastAttemptAt` on EVERY outcome this run
// actually attempts (priced, no-price, refused, unexpected error) and orders by THAT column
// instead — an attempted row, whatever its outcome, always moves behind an unattempted one.
describe('#1310: an attempt stamp on every outcome, not only a successful price', () => {
  it('a row that never prices this run is still stamped, exactly like a priced row', async () => {
    const stuck = cand({ id: 'stuck-1', companyName: 'NeverPrices', symbol: 'NOSYM' });
    const priceable = cand({ id: 'priceable-1', companyName: 'PricesFine', symbol: 'FINE' });
    const h = harness([stuck, priceable], { NOSYM: none('NSE', 4), FINE: price('NSE', 10, 1, 'EQ') }, {});
    const s = await runPostListingPriceJob(h.deps);
    expect(s.noPrice).toEqual(['NeverPrices']);
    expect(s.updated).toEqual(['PricesFine']);
    expect(h.attempts.map((a) => a.id).sort()).toEqual(['priceable-1', 'stuck-1']);
  });

  it('a refused (outage) row is also stamped', async () => {
    const c = cand({ id: 'refused-1', companyName: 'Refused', symbol: 'REF' });
    const h = harness([c], { REF: refused('NSE') }, {});
    const s = await runPostListingPriceJob(h.deps);
    expect(s.refused).toEqual(['Refused']);
    expect(h.attempts.map((a) => a.id)).toEqual(['refused-1']);
  });

  // #1310 round 2, MINOR-2: the candidate's own bug/unexpected-throw path (Round 5 Tier A
  // MINOR 6's catch-and-continue) must ALSO stamp, or a stock whose dependency happens to throw
  // this run pins the front forever exactly like a never-priceable one did before this fix.
  it('a candidate whose read throws an unexpected error is also stamped (Round 5 MINOR 6 path)', async () => {
    const c = cand({ id: 'exploded-1', companyName: 'Exploded', symbol: 'BOOM' });
    const h = harness([c], {}, {});
    h.deps.readNse = async () => { throw new Error('nse client exploded'); };
    const s = await runPostListingPriceJob(h.deps);
    expect(s.refused).toEqual(['Exploded']);
    expect(h.attempts.map((a) => a.id)).toEqual(['exploded-1']);
  });

  it('a candidate the run never reaches (past the deadline) is NOT stamped — mutation guard: a\n     stamp on notReached would wrongly let a never-reached row skip the front of the next run', async () => {
    const cs = [cand({ id: 'reached-1', companyName: 'Reached', symbol: 'R1' }), cand({ id: 'not-reached-1', companyName: 'NotReached', symbol: 'R2' })];
    const h = harness(cs, { R1: price('NSE', 1, 1, 'EQ'), R2: price('NSE', 2, 1, 'EQ') }, {});
    let t = 0;
    const s = await runPostListingPriceJob({ ...h.deps, deadlineAt: 100, clock: () => (t += 60) });
    expect(s.notReached).toEqual(['NotReached']);
    expect(h.attempts.map((a) => a.id)).toEqual(['reached-1']);
  });

  it('the real starvation shape: 60 never-priceable rows sorted ahead of 3 priceable ones no ' +
    'longer starve them forever across bounded runs — reproduces `selectPriceCandidates`\'s own ' +
    'ORDER BY (`priceLastAttemptAt asc nulls first, id asc`) in memory, since that query itself ' +
    'needs a live DB; RED before this fix (an unstamped noPrice row never leaves the front, so ' +
    'the loop below would still show 0 priced after 5 runs), GREEN after it', async () => {
    type Row = { id: string; companyName: string; symbol: string; lastAttempt: number | null };
    // 'a...' ids sort before 'z...' ids on every tie, mirroring #1310's measured shape where the
    // never-priceable rows (alphabetically-first company names in the real staging list) pin the
    // front of the id-tiebroken order.
    const stuckRows: Row[] = Array.from({ length: 60 }, (_, i) => ({ id: `a-stuck-${String(i).padStart(2, '0')}`, companyName: `Stuck${i}`, symbol: `S${i}`, lastAttempt: null }));
    const okRows: Row[] = Array.from({ length: 3 }, (_, i) => ({ id: `z-ok-${i}`, companyName: `Ok${i}`, symbol: `O${i}`, lastAttempt: null }));
    let rows = [...stuckRows, ...okRows];
    const REACH_PER_RUN = 20; // simulates the 3-minute deadline only reaching a slice per run
    let anyOkPricedEver = false;
    for (let run = 1; run <= 5 && !anyOkPricedEver; run++) {
      rows = [...rows].sort((a, b) => {
        if (a.lastAttempt === null && b.lastAttempt !== null) return -1;
        if (a.lastAttempt !== null && b.lastAttempt === null) return 1;
        if (a.lastAttempt !== null && b.lastAttempt !== null && a.lastAttempt !== b.lastAttempt) return a.lastAttempt - b.lastAttempt;
        return a.id.localeCompare(b.id);
      });
      const walked = rows.slice(0, REACH_PER_RUN);
      const nse: Record<string, QuoteOutcome> = {};
      for (const r of walked) nse[r.symbol] = r.id.startsWith('z-ok-') ? price('NSE', 10, 1, 'EQ') : none('NSE', 4);
      const h = harness(walked.map((r) => cand({ id: r.id, companyName: r.companyName, symbol: r.symbol })), nse, {});
      const s = await runPostListingPriceJob(h.deps);
      if (s.updated.length > 0) anyOkPricedEver = true;
      for (const a of h.attempts) {
        const row = rows.find((r) => r.id === a.id)!;
        row.lastAttempt = run;
      }
    }
    expect(anyOkPricedEver).toBe(true);
  });
});

describe('the lock and bounds (round 2, Tier A MAJOR 2)', () => {
  it('takes the §2.1 live lock: scraper:live, 4-minute TTL, a run deadline inside it', () => {
    expect(PRICE_LOCK_RESOURCE).toBe('scraper:live');
    expect(PRICE_LOCK_TTL_MS).toBe(240_000);
    expect(PRICE_JOB_DEADLINE_MS).toBeLessThan(PRICE_LOCK_TTL_MS - 15_000);
  });
});

describe('createPacer (round 2, Tier A MAJOR 3)', () => {
  it('spaces consecutive calls by the gap and does not wait before the first', async () => {
    let clock = 1_000;
    const slept: number[] = [];
    const wait = createPacer(400, { now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms; } });
    await wait();
    clock += 100;
    await wait();
    clock += 500;
    await wait();
    expect(slept).toEqual([300]);
  });
});

describe('the window (IST)', () => {
  it('09:15-15:30 IST Mon-Fri inclusive; 09:14, 15:31 and Saturday are outside', () => {
    expect(isPriceJobWindowIST(new Date('2026-09-24T03:44:00Z'))).toBe(false); // 09:14 IST
    expect(isPriceJobWindowIST(new Date('2026-09-24T03:45:00Z'))).toBe(true); // 09:15 IST
    expect(isPriceJobWindowIST(new Date('2026-09-24T10:00:00Z'))).toBe(true); // 15:30 IST
    expect(isPriceJobWindowIST(new Date('2026-09-24T10:01:00Z'))).toBe(false); // 15:31 IST
    expect(isPriceJobWindowIST(new Date('2026-09-26T06:45:00Z'))).toBe(false); // Saturday 12:15 IST
  });
  it('the close read is the 15:30 IST wake only', () => {
    expect(isCloseReadIST(new Date('2026-09-24T10:00:05Z'))).toBe(true); // 15:30:05 IST
    expect(isCloseReadIST(new Date('2026-09-24T09:44:00Z'))).toBe(false); // 15:14 IST
  });
  it('the 90-day floor is an IST date: at 00:30 IST on 24 Sep (still 23 Sep UTC) it is 26 Jun', () => {
    expect(istDateDaysBefore(new Date('2026-09-23T19:00:00Z'), 90)).toBe('2026-06-26');
  });
});

describe('writePostListingPrice (the narrow write)', () => {
  const run = async (existingPrice: unknown, existingAsOf: unknown = null, asOf = new Date('2026-09-24T06:47:31Z')) => {
    const updates: Array<Record<string, unknown>> = [];
    const tracked: string[] = [];
    const res = await writePostListingPrice({
      ipoRepository: { update: async () => undefined, updateReportingHolds: async (_id, data) => { updates.push(data); return { dropped: [] }; } },
      fieldSources: { trackFieldUpdate: async (i) => { tracked.push(`${i.fieldName}:${i.source}`); } },
      sourceTrackingEnabled: true,
      ipoId: 'ipo-1',
      existing: { currentPrice: existingPrice, currentPriceUpdatedAt: existingAsOf },
      price: 117.31,
      asOf,
      source: 'NSE',
    });
    return { res, updates, tracked };
  };

  it('SETs exactly current_price and current_price_updated_at, one provenance row each', async () => {
    const { res, updates, tracked } = await run('98.40');
    expect(res.outcome).toBe('updated');
    expect(updates).toHaveLength(1);
    expect(Object.keys(updates[0]).sort()).toEqual([...POST_LISTING_PRICE_COLUMNS].sort());
    expect(updates[0]).toEqual({ currentPrice: '117.31', currentPriceUpdatedAt: new Date('2026-09-24T06:47:31Z') });
    expect(tracked).toEqual(['currentPrice:NSE', 'currentPriceUpdatedAt:NSE']);
  });

  it('an identical price at the same as-of writes nothing (OD-73 no-op)', async () => {
    const { res, updates, tracked } = await run('117.31', new Date('2026-09-24T06:47:31Z'));
    expect(res.outcome).toBe('unchanged');
    expect(updates).toEqual([]);
    expect(tracked).toEqual([]);
  });

  it('an identical price read later moves only the as-of (§2.1 Label: the time it was read)', async () => {
    const { res, updates, tracked } = await run('117.31', new Date('2026-09-24T06:32:31Z'));
    expect(res.outcome).toBe('confirmed');
    expect(updates).toEqual([{ currentPriceUpdatedAt: new Date('2026-09-24T06:47:31Z') }]);
    expect(tracked).toEqual(['currentPriceUpdatedAt:NSE']);
  });

  it('an as-of OLDER than the stored one is refused, even with a different price (monotonic as-of)', async () => {
    const { res, updates, tracked } = await run('120.00', new Date('2026-09-24T07:02:31Z'));
    expect(res.outcome).toBe('stale');
    expect(updates).toEqual([]);
    expect(tracked).toEqual([]);
  });

  it('the stored as-of as naive UTC text (a raw read) is compared as UTC', async () => {
    const { res } = await run('120.00', '2026-09-24 07:02:31');
    expect(res.outcome).toBe('stale');
  });
});

describe('writePostListingState (the cached NSE series)', () => {
  it('SETs only price_nse_series; nothing else', async () => {
    const updates: Array<Record<string, unknown>> = [];
    const repo = { update: async (_id: string, data: Record<string, unknown>) => { updates.push(data); } };
    await writePostListingState({ ipoRepository: repo, ipoId: 'i', patch: { nseSeries: 'ST' } });
    expect(updates).toEqual([{ priceNseSeries: 'ST' }]);
  });

  it('an empty patch writes nothing', async () => {
    const updates: Array<Record<string, unknown>> = [];
    const repo = { update: async (_id: string, data: Record<string, unknown>) => { updates.push(data); } };
    const written = await writePostListingState({ ipoRepository: repo, ipoId: 'i', patch: {} });
    expect(updates).toEqual([]);
    expect(written).toEqual([]);
  });
});

describe('round 5 (Tier A MAJOR 1 + MAJOR 2): a price answer is validated before it is written', () => {
  const futurePrice = (exchange: 'NSE' | 'BSE', isin?: string | null): QuoteOutcome => ({
    kind: 'price', exchange, price: 100, calls: 1,
    // NOW is 2026-09-24T06:45:00Z; 10 minutes ahead, past the 5-minute skew budget.
    asOf: new Date('2026-09-24T06:55:00Z'), asOfText: '24-Sep-2026 12:25:00',
    ...(isin !== undefined ? { isin } : {}),
  });

  it('an as-of more than 5 minutes ahead of now is refused: no write, no state write, logged by name and cause', async () => {
    const c = cand({ companyName: 'Future', symbol: 'FUT', isin: 'INE000000010' });
    const h = harness([c], { FUT: futurePrice('NSE') }, {});
    const logs: string[] = [];
    const s = await runPostListingPriceJob({ ...h.deps, log: (line) => logs.push(line) });
    expect(h.prices).toEqual([]);
    expect(h.states).toEqual([]);
    expect(s.refused).toEqual(['Future']);
    expect(logs.join(' | ')).toMatch(/Future NSE read refused — as-of .* more than 5 minutes ahead of now/);
  });

  it('an as-of exactly 5 minutes ahead of now is accepted (boundary, not refused)', async () => {
    const c = cand({ companyName: 'Boundary', symbol: 'BND' });
    const boundary: QuoteOutcome = {
      kind: 'price', exchange: 'NSE', price: 50, calls: 1, series: 'EQ',
      asOf: new Date('2026-09-24T06:50:00Z'), asOfText: '24-Sep-2026 12:20:00',
    };
    const h = harness([c], { BND: boundary }, {});
    const s = await runPostListingPriceJob(h.deps);
    expect(h.prices).toEqual([{ id: 'id-Boundary', exchange: 'NSE', price: 50 }]);
    expect(s.updated).toEqual(['Boundary']);
  });

  it('the exchange ISIN disagreeing with the stored ISIN is refused: no write, logged by symbol and both ISINs', async () => {
    const c = cand({ companyName: 'Mismatch', symbol: 'MIS', isin: 'INE000000011' });
    const h = harness([c], { MIS: price('NSE', 100, 1, 'EQ') }, {});
    (h.deps.readNse as any) = async () => ({ ...price('NSE', 100, 1, 'EQ'), isin: 'INE000000099' });
    const logs: string[] = [];
    const s = await runPostListingPriceJob({ ...h.deps, log: (line) => logs.push(line) });
    expect(h.prices).toEqual([]);
    expect(s.refused).toEqual(['Mismatch']);
    expect(logs.join(' | ')).toMatch(/Mismatch NSE read refused — ISIN mismatch: stored INE000000011, NSE answered INE000000099/);
  });

  it('a matching exchange ISIN is accepted with no note', async () => {
    const c = cand({ companyName: 'Match', symbol: 'MTC', isin: 'INE012G01022' });
    const h = harness([c], { MTC: { ...price('NSE', 100, 1, 'EQ'), isin: 'INE012G01022' } }, {});
    const logs: string[] = [];
    const s = await runPostListingPriceJob({ ...h.deps, log: (line) => logs.push(line) });
    expect(s.updated).toEqual(['Match']);
    expect(logs.join(' | ')).not.toMatch(/not compared/);
  });

  it('a null stored ISIN is never compared (F-160) but the gap is logged, and the price is still written', async () => {
    const c = cand({ companyName: 'NoIsin', symbol: 'NOI', isin: null });
    const h = harness([c], { NOI: { ...price('NSE', 100, 1, 'EQ'), isin: 'INE012G01022' } }, {});
    const logs: string[] = [];
    const s = await runPostListingPriceJob({ ...h.deps, log: (line) => logs.push(line) });
    expect(h.prices).toEqual([{ id: 'id-NoIsin', exchange: 'NSE', price: 100 }]);
    expect(s.updated).toEqual(['NoIsin']);
    expect(logs.join(' | ')).toMatch(/stored ISIN is null; NSE answered INE012G01022 \(not compared, F-160\)/);
  });

  it('#987: an as-of dated before the listing date is refused: no write, no state write, logged by name and both dates', async () => {
    // Listed 2026-09-17; the quote's as-of is 2019-06-15 IST -- long before it ever listed
    // (the reviewer's real probe on #972). Only a future-skew check existed before this.
    const c = cand({ companyName: 'PreListing', symbol: 'PRL', isin: null, listingDate: '2026-09-17' });
    const stalePrice: QuoteOutcome = {
      kind: 'price', exchange: 'NSE', price: 250, calls: 1, series: 'EQ',
      asOf: new Date('2019-06-15T04:00:00Z'), asOfText: '15-Jun-2019 09:30:00',
    };
    const h = harness([c], { PRL: stalePrice }, {});
    const logs: string[] = [];
    const s = await runPostListingPriceJob({ ...h.deps, log: (line) => logs.push(line) });
    expect(h.prices).toEqual([]);
    expect(h.states).toEqual([]);
    expect(s.refused).toEqual(['PreListing']);
    expect(logs.join(' | ')).toMatch(
      /PreListing NSE read refused — as-of .* is before the listing date 2026-09-17/
    );
  });

  it('#987: an as-of on the listing date itself is accepted (boundary, not refused)', async () => {
    const c = cand({ companyName: 'ListingDay', symbol: 'LST', listingDate: '2026-09-17' });
    const onListingDay: QuoteOutcome = {
      kind: 'price', exchange: 'NSE', price: 300, calls: 1, series: 'EQ',
      // 2026-09-17T10:00:00Z is 2026-09-17 15:30 IST -- same IST calendar day as listing.
      asOf: new Date('2026-09-17T10:00:00Z'), asOfText: '17-Sep-2026 15:30:00',
    };
    const h = harness([c], { LST: onListingDay }, {});
    const s = await runPostListingPriceJob(h.deps);
    expect(h.prices).toEqual([{ id: 'id-ListingDay', exchange: 'NSE', price: 300 }]);
    expect(s.updated).toEqual(['ListingDay']);
  });

  it('#987: a failed series-state write after a successful price write does not double-count the stock', async () => {
    const c = cand({ companyName: 'StateFail', symbol: 'SF', nseSeries: 'OLD' });
    const h = harness([c], { SF: price('NSE', 88, 1, 'EQ') }, {});
    h.deps.writeState = async () => { throw new Error('state write boom'); };
    const logs: string[] = [];
    const s = await runPostListingPriceJob({ ...h.deps, log: (line) => logs.push(line) });
    // The price write already succeeded and is counted exactly once.
    expect(h.prices).toEqual([{ id: 'id-StateFail', exchange: 'NSE', price: 88 }]);
    expect(s.updated).toEqual(['StateFail']);
    expect(s.refused).toEqual([]);
    expect(logs.join(' | ')).toMatch(/StateFail price updated but series-state write failed \(non-fatal\): state write boom/);
  });

  it('one candidate throwing an unexpected error is refused and logged, but never stops the rest of the run', async () => {
    const good = cand({ companyName: 'Good', symbol: 'GOOD' });
    const bad = cand({ companyName: 'Bad', symbol: 'BAD' });
    const h = harness([bad, good], { GOOD: price('NSE', 42, 1, 'EQ') } as any, {});
    (h.deps.readNse as any) = async (s: string) => {
      if (s === 'BAD') throw new Error('boom: unexpected shape');
      return price('NSE', 42, 1, 'EQ');
    };
    const logs: string[] = [];
    const s = await runPostListingPriceJob({ ...h.deps, log: (line) => logs.push(line) });
    expect(s.refused).toEqual(['Bad']);
    expect(s.updated).toEqual(['Good']);
    expect(h.prices).toEqual([{ id: 'id-Good', exchange: 'NSE', price: 42 }]);
    expect(logs.join(' | ')).toMatch(/Bad refused — unexpected error, run continues: boom: unexpected shape/);
  });
});

// #1310 round 2, MINOR-3: the wake's exit-code rule as a pure, unit-tested function.
describe('decidePriceJobExit (#1310 round 2, MINOR-3)', () => {
  it('an outage with no deadline hit (refused>0, priced=0, notReached=0) exits 1', () => {
    expect(decidePriceJobExit({ refused: 3, priced: 0, notReached: 0 }).code).toBe(1);
  });

  it('the deadline hit with 0 priced (notReached>0) exits 0, never 1', () => {
    expect(decidePriceJobExit({ refused: 5, priced: 0, notReached: 10 }).code).toBe(0);
  });

  it('refused>0 with priced>0 (some rows priced this run) exits 0', () => {
    expect(decidePriceJobExit({ refused: 4, priced: 2, notReached: 0 }).code).toBe(0);
  });

  it('a clean run (no refused, no notReached) exits 0', () => {
    expect(decidePriceJobExit({ refused: 0, priced: 12, notReached: 0 }).code).toBe(0);
  });

  it('every decision carries a non-empty reason string', () => {
    for (const params of [
      { refused: 3, priced: 0, notReached: 0 },
      { refused: 5, priced: 0, notReached: 10 },
      { refused: 4, priced: 2, notReached: 0 },
      { refused: 0, priced: 0, notReached: 0 },
    ]) {
      expect(decidePriceJobExit(params).reason.length).toBeGreaterThan(0);
    }
  });
});

describe('OD-246: each exchange quote is handed to writeQuotes with its own as-of', () => {
  type Q = Extract<QuoteOutcome, { kind: 'price' }>;
  const withQuotes = (h: ReturnType<typeof harness>) => {
    const quotes: Array<{ id: string; nse?: Q; bse?: Q }> = [];
    h.deps.writeQuotes = async (c, q) => { quotes.push({ id: c.id, nse: q.nse, bse: q.bse }); };
    return quotes;
  };
  const bseAt = (p: number): QuoteOutcome => ({ kind: 'price', exchange: 'BSE', price: p, asOf: new Date('2026-09-24T06:40:00Z'), asOfText: '24-Sep-2026 12:10:00', calls: 1 });

  it('NSE wins and the ISIN is known: BSE is read as well and both quotes are written (2 calls + 1 list)', async () => {
    const h = harness([cand({ companyName: 'Hero', symbol: 'HERO', isin: 'INE1' })], { HERO: price('NSE', 117.31) }, { B1: bseAt(117.5) }, { INE1: 'B1' });
    const quotes = withQuotes(h);
    const s = await runPostListingPriceJob(h.deps);
    expect(quotes).toHaveLength(1);
    expect(quotes[0].nse?.price).toBe(117.31);
    expect(quotes[0].bse?.price).toBe(117.5);
    expect(quotes[0].bse?.asOf.toISOString()).toBe('2026-09-24T06:40:00.000Z');
    expect(s.calls).toEqual({ nse: 1, bse: 1, bseList: 1, total: 3 });
  });

  it('a BSE outage on the extra read leaves the NSE quote written and the run clean', async () => {
    const h = harness([cand({ companyName: 'Hero', symbol: 'HERO', isin: 'INE1' })], { HERO: price('NSE', 117.31) }, { B1: refused('BSE') }, { INE1: 'B1' });
    const quotes = withQuotes(h);
    const s = await runPostListingPriceJob(h.deps);
    expect(quotes[0].nse?.price).toBe(117.31);
    expect(quotes[0].bse).toBeUndefined();
    expect(s.refused).toEqual([]);
    expect(s.updated).toEqual(['Hero']);
  });

  it('NSE has no price and BSE answers: only the BSE quote is handed over', async () => {
    const h = harness([cand({ companyName: 'Sme', symbol: 'SME', isin: 'INE2' })], { SME: none('NSE', 1) }, { B2: bseAt(55) }, { INE2: 'B2' });
    const quotes = withQuotes(h);
    await runPostListingPriceJob(h.deps);
    expect(quotes[0].nse).toBeUndefined();
    expect(quotes[0].bse?.price).toBe(55);
  });

  it('a throwing quote write is swallowed: the price outcome and the attempt stamp stand', async () => {
    const h = harness([cand({ companyName: 'Hero', symbol: 'HERO' })], { HERO: price('NSE', 117.31) }, {});
    h.deps.writeQuotes = async () => { throw new Error('db down'); };
    const s = await runPostListingPriceJob(h.deps);
    expect(s.updated).toEqual(['Hero']);
    expect(s.refused).toEqual([]);
    expect(h.attempts).toHaveLength(1);
  });
});

describe('2A.4: BSE refusing every price request fails the run, even when NSE priced every row', () => {
  const ROWS = [
    cand({ companyName: 'A', symbol: 'AAA', isin: 'INE000000001' }),
    cand({ companyName: 'B', symbol: 'BBB', isin: 'INE000000002' }),
  ];
  const SCRIPS = { INE000000001: '500001', INE000000002: '500002' };
  const NSE = { AAA: price('NSE', 10), BBB: price('NSE', 20) };
  const unanswered: QuoteOutcome = { kind: 'refused', exchange: 'BSE', detail: 'HTTP 403: Access Denied', noAnswer: true, calls: 1 };

  // The wake always passes writeQuotes, which is why BSE is read even when NSE wins.
  const harness = (...a: Parameters<typeof baseHarness>) => {
    const h = baseHarness(...a);
    h.deps.writeQuotes = async () => {};
    return h;
  };

  const decide = (s: Awaited<ReturnType<typeof runPostListingPriceJob>>) =>
    decidePriceJobExit({
      refused: s.refused.length,
      priced: s.updated.length + s.confirmed.length + s.unchanged.length + s.stale.length,
      notReached: s.notReached.length,
      bse: s.bseAccess,
    });

  it('every BSE request refused: exit 1 naming BSE and the count, NSE prices still written', async () => {
    const h = harness(ROWS, NSE, { '500001': unanswered, '500002': unanswered }, SCRIPS);
    const d = decide(await runPostListingPriceJob(h.deps));
    expect(h.prices).toHaveLength(2);
    expect(d).toEqual({ code: 1, reason: 'BSE refused every price request this run (2 of 2): HTTP 403: Access Denied' });
  });

  it('some refused: exit 0', async () => {
    const h = harness(ROWS, NSE, { '500001': unanswered, '500002': price('BSE', 20) }, SCRIPS);
    expect(decide(await runPostListingPriceJob(h.deps)).code).toBe(0);
  });

  it('none refused: exit 0', async () => {
    const h = harness(ROWS, NSE, { '500001': price('BSE', 10), '500002': price('BSE', 20) }, SCRIPS);
    expect(decide(await runPostListingPriceJob(h.deps)).code).toBe(0);
  });

  it('no BSE request in the run: exit 0', async () => {
    const h = harness([cand({ companyName: 'A', symbol: 'AAA' })], NSE, {});
    const s = await runPostListingPriceJob(h.deps);
    expect(s.bseAccess).toMatchObject({ asked: 0, unanswered: 0 });
    expect(decide(s).code).toBe(0);
  });

  it('BSE answered but had no usable price (suspended, no trade yet) is not a refusal', async () => {
    const h = harness(ROWS, NSE, { '500001': refused('BSE', 'scrip suspended'), '500002': refused('BSE', 'no traded price yet') }, SCRIPS);
    expect(decide(await runPostListingPriceJob(h.deps)).code).toBe(0);
  });

  it('BSE refuses the scrip list, so no price can be asked: exit 1', async () => {
    const h = harness(ROWS, NSE, {}, SCRIPS);
    const d = decide(await runPostListingPriceJob({ ...h.deps, loadBseScrips: async () => { throw new Error('HTTP 403'); } }));
    expect(d).toEqual({ code: 1, reason: 'BSE refused the scrip list, so no BSE price could be asked: HTTP 403' });
  });
});
