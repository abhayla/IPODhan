import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkMarketMakerShares } from '../../../../packages/shared/src/write-path/new-field-checks';
import { readNseDetailRowFields, type DataRow } from '../../../src/scrapers/nse-detail-fields';
import { runMarketMakerFillJob, makeMarketMakerFillDeps, type MarketMakerCandidate, type MarketMakerFillDeps } from '../../../src/services/market-maker-fill';

/** Which database handle each half of the write was given, and what survived the transaction. */
const writes = vi.hoisted(() => ({ handles: [] as unknown[], sourceRowFails: false }));
vi.mock('@ipodhan/shared', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  IPORepository: class {
    constructor(private db: { staged: string[] }) {}
    async writeChildRowFields() { writes.handles.push(this.db); this.db.staged.push('value'); return { written: true }; }
  },
  FieldSourcesRepository: class {
    constructor(private db: { staged: string[] }) {}
    withDb(tx: { staged: string[] }) { return new (this.constructor as any)(tx); }
    async trackFieldUpdate() {
      writes.handles.push(this.db);
      if (writes.sourceRowFails) throw new Error('field_sources insert failed');
      this.db.staged.push('source');
    }
  },
}));

/** Real captured NSE ipo-detail replies (tests/fixtures/nse, captured 3 Oct 2026). */
const payload = (name: string) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../fixtures/nse/ipo-detail-${name}.live-2026-10-03.json`, import.meta.url)), 'utf8'));
const read = (name: string) => readNseDetailRowFields(payload(name).issueInfo.dataList as DataRow[]).marketMakerShares;

describe('NSE "Issue Size" row: market maker portion', () => {
  it('reads the share count an SME reply prints', () => {
    expect(read('EVENTIONS')).toEqual({ value: 162000 });
    expect(read('GREENASIA')).toEqual({ value: 355200 });
  });
  it('is absent on a mainboard reply, which prints only other portions', () => {
    expect(read('RUNWALENTR')).toEqual({ absent: true });
    expect(read('MONEYVIEW')).toEqual({ absent: true });
  });
  it('is an error, never a number, when the portion is named without a share count', () => {
    const rows = [{ title: 'Issue Size', value: 'Fresh Issue (Including Market Maker portion of Rs. 50 Lakhs)' }];
    expect(readNseDetailRowFields(rows).marketMakerShares).toHaveProperty('error');
  });
});

describe('market maker shares check', () => {
  // Conceptia Technologies: 1,31,200 of 26,01,600 shares (5.04%), Rs 21.07 cr at a cap of Rs 81.
  const ctx = { segment: 'SME' as const, issueSizeInr: 210700000, priceMax: 81 };
  const codes = (v: number, c: object = ctx) => checkMarketMakerShares(v, c as never).map((i) => i.message.split(' ')[0]);
  it('accepts the real portion', () => expect(checkMarketMakerShares(131200, ctx as never)).toEqual([]));
  it('refuses zero', () => expect(codes(0).length).toBe(1));
  it('refuses a number that is not a market maker share of the issue', () => {
    expect(codes(13120).length).toBe(1); // 0.5%
    expect(codes(1312000).length).toBe(1); // 50%
    expect(codes(99999999).length).toBe(1); // larger than the issue
  });
  it('refuses a mainboard issue', () => expect(codes(131200, { ...ctx, segment: 'MAINBOARD' }).length).toBe(1));
});

describe('market maker fill job', () => {
  const eventions: MarketMakerCandidate = {
    id: 'i1', slug: 'eventions', companyName: 'x', nseIssueKeys: ['EVENTIONS|SME'],
    openDate: null, closeDate: null, issueSize: 381187200, priceMax: 118, // 32,30,400 x 118
  };
  const deps = (c: MarketMakerCandidate, over: Partial<MarketMakerFillDeps> = {}) => {
    const write = vi.fn(async () => ({ written: true }));
    const d: MarketMakerFillDeps = {
      loadCandidates: async () => [c], lastTriedAt: async () => null, markTried: async () => {},
      fetchDetail: async () => payload('EVENTIONS'),
      parse: () => ({ kind: 'ok', fields: { marketMakerShares: { value: 162000 } } }) as never,
      write, logger: { info: () => {}, warn: () => {} }, ...over,
    };
    return { d, write };
  };
  it('writes the NSE figure through the write door', async () => {
    const { d, write } = deps(eventions);
    const s = await runMarketMakerFillJob(d);
    expect(write).toHaveBeenCalledWith('i1', 162000, expect.stringContaining('nseindia.com'));
    expect(s.filledIds).toEqual(['i1']);
  });
  it('writes nothing when the figure fails the check, and says why', async () => {
    const { d, write } = deps({ ...eventions, issueSize: 3000000000 });
    const s = await runMarketMakerFillJob(d);
    expect(write).not.toHaveBeenCalled();
    expect(s.refused).toHaveLength(1);
  });
  it('writes nothing without an issue size and cap to judge it against', async () => {
    const { d, write } = deps({ ...eventions, issueSize: null });
    await runMarketMakerFillJob(d);
    expect(write).not.toHaveBeenCalled();
  });
  it('writes nothing when identity is not proven', async () => {
    const { d, write } = deps(eventions, { parse: () => ({ kind: 'identity_mismatch', cause: 'other company' }) });
    const s = await runMarketMakerFillJob(d);
    expect(write).not.toHaveBeenCalled();
    expect(s.refused).toEqual([{ slug: 'eventions', reason: 'other company' }]);
  });
});

/** A Redis that honours `EX` against a clock the test moves. */
const clockRedis = (clock: { now: number }) => {
  const store = new Map<string, { value: string; until: number }>();
  return {
    get: async (k: string) => { const e = store.get(k); return e && e.until > clock.now ? e.value : null; },
    set: async (k: string, value: string, _ex: string, seconds: number) => { store.set(k, { value, until: clock.now + seconds * 1000 }); },
  };
};
const HOUR = 3_600_000;

describe('market maker fill: rows that keep failing cannot hold the cap', () => {
  const candidate = (id: string, closeDate: string): MarketMakerCandidate => ({
    id, slug: id, companyName: 'x', nseIssueKeys: [`${id}|SME`],
    openDate: null, closeDate, issueSize: 381187200, priceMax: 118,
  });
  const old = (n: number) => Array.from({ length: n }, (_, i) => candidate(`old${i + 1}`, '2026-01-10'));
  const live = (n: number) => Array.from({ length: n }, (_, i) => candidate(`live${i + 1}`, '2027-01-10'));

  /** The real live deps (memo and its TTL) on a moving clock; only the database and NSE are fakes. */
  const harness = (rows: () => MarketMakerCandidate[], bad: (id: string) => 'throws' | 'refused' | null) => {
    const clock = { now: Date.parse('2026-12-23T04:00:00Z') };
    const real = makeMarketMakerFillDeps({}, clockRedis(clock) as never, { info: () => {}, warn: () => {} });
    const reads: string[] = [];
    const deps: MarketMakerFillDeps = {
      ...real,
      now: () => clock.now,
      loadCandidates: async () => rows(),
      fetchDetail: async (symbol) => {
        reads.push(symbol);
        if (bad(symbol) === 'throws') throw new Error('HTTP 500');
        return symbol;
      },
      parse: (_p, symbol) => (bad(symbol) === 'refused'
        ? { kind: 'identity_mismatch', cause: 'other company' }
        : { kind: 'ok', fields: { marketMakerShares: { value: 162000 } } }) as never,
      write: async () => ({ written: true }),
    };
    /** One run `hours` after the previous one; returns the ids it read. */
    const run = async (hours = 0) => {
      clock.now += hours * HOUR;
      reads.length = 0;
      const summary = await runMarketMakerFillJob(deps);
      return { read: [...reads], summary };
    };
    return { run };
  };
  const firstFive = (kind: 'throws' | 'refused') => (id: string) => (/^old[1-5]$/.test(id) ? kind : null);

  it.each(['throws', 'refused'] as const)('reaches the sixth row on the next daily run when five newest always %s', async (kind) => {
    const { run } = harness(() => old(6), firstFive(kind));
    expect((await run()).read).toEqual(['old1', 'old2', 'old3', 'old4', 'old5']);
    expect((await run(24)).read[0]).toBe('old6');
  });

  it('does not read the same row again on a wake within the same day', async () => {
    const { run } = harness(() => old(5), firstFive('throws'));
    await run();
    expect((await run(0.5)).read).toEqual([]);
    expect((await run(23.5)).read).toHaveLength(5);
  });

  it('reads a newly listed live IPO on the next run, ahead of the rows already tried', async () => {
    let rows = old(20);
    const { run } = harness(() => rows, () => 'refused');
    await run();
    rows = [...live(1), ...old(20)];
    expect((await run(24)).read[0]).toBe('live1');
  });

  it('keeps one read a run for closed issues when live ones keep being refused', async () => {
    const { run } = harness(() => [...live(8), ...old(2)], (id) => (id.startsWith('live') ? 'refused' : null));
    expect((await run()).read).toEqual(['live1', 'live2', 'live3', 'live4', 'old1']);
    expect((await run(24)).read).toEqual(['live5', 'live6', 'live7', 'live8', 'old2']);
  });

  it.each([
    ['no NSE key', { nseIssueKeys: [] as string[] }],
    ['two NSE keys', { nseIssueKeys: ['A|SME', 'B|SME'] }],
    ['no issue size', { issueSize: null }],
    ['no price cap', { priceMax: null }],
  ])('a row with %s does not take the closed turn', async (_n, gap) => {
    // Five readable live rows fill the run; the unreadable closed row is never stamped, so it sorts oldest.
    let rows = [...live(5), ...old(1)];
    const { run } = harness(() => rows, () => 'refused');
    await run(); // old1 has been tried; it is now the only readable closed row
    rows = [...live(5), { ...candidate('blind', '2026-01-10'), ...gap }, ...old(1)];
    expect((await run(24)).read).toContain('old1');
  });

  it('is a failed step when most reads fail, or every one does, not for one dead reply among several', async () => {
    const failing = async (count: number, bad: number) => {
      const { run } = harness(() => old(count), (id) => (Number(id.slice(3)) <= bad ? 'throws' : null));
      return (await run()).summary.systemicFailure;
    };
    expect(await failing(1, 1)).toBe(true);
    expect(await failing(2, 1)).toBe(false);
    expect(await failing(4, 1)).toBe(false);
    expect(await failing(4, 2)).toBe(true);
  });
});

describe('market maker fill write: the value and its source row land together', () => {
  const makeDb = () => {
    const committed: string[] = [];
    return {
      committed,
      staged: committed, // writes made outside a transaction are committed at once
      async transaction<T>(fn: (tx: { staged: string[] }) => Promise<T>): Promise<T> {
        const tx = { staged: [] as string[] };
        const out = await fn(tx);
        committed.push(...tx.staged);
        return out;
      },
    };
  };
  const write = async () => {
    const db = makeDb();
    const deps = makeMarketMakerFillDeps(db, {} as never, { info: () => {}, warn: () => {} });
    const result = await deps.write('i1', 162000, 'https://www.nseindia.com/x').catch((e: Error) => e.message);
    return { db, result };
  };

  it('commits both through one transaction', async () => {
    writes.handles = []; writes.sourceRowFails = false;
    const { db, result } = await write();
    expect(result).toEqual({ written: true });
    expect(db.committed).toEqual(['value', 'source']);
    expect(writes.handles[0]).toBe(writes.handles[1]);
  });

  it('leaves no value behind when the source row fails', async () => {
    writes.handles = []; writes.sourceRowFails = true;
    const { db, result } = await write();
    expect(result).toBe('field_sources insert failed');
    expect(db.committed).toEqual([]);
  });
});
