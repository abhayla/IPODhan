import { describe, it, expect, vi } from 'vitest';
import {
  inRereadWindow,
  requestReread,
  loadRequestedRereads,
  REREAD_REQUEST_KEY,
} from '../../../src/services/reread-window.js';
import { selectRereadCandidates, type RereadIpoRow, type StoredReadDocument } from '../../../src/services/document-cycle.js';
import { drainCurrentRereads, type CurrentRereadDrainDeps } from '../../../src/services/current-reread-drain.js';

// 26 Dec 2026, 16:30 IST.
const NOW = new Date('2026-12-26T11:00:00Z');

describe('D177: which IPOs the automatic re-read takes', () => {
  it.each([
    ['closed 7 days ago', 'CLOSED', '2026-12-19', true],
    ['closed 8 days ago', 'CLOSED', '2026-12-18', false],
    ['open', 'OPEN', '2026-12-28', true],
    ['upcoming', 'UPCOMING', '2027-01-05', true],
    ['listed, closed inside the 7 days', 'LISTED', '2026-12-22', true],
    ['listed, closed before the 7 days', 'LISTED', '2026-12-10', false],
    ['stale OPEN status, closed 8 days ago', 'OPEN', '2026-12-18', false],
    ['no close date, upcoming', 'UPCOMING', null, true],
    ['no close date, open', 'OPEN', null, true],
    ['no close date, closed', 'CLOSED', null, false],
    ['no close date, listed', 'LISTED', null, false],
    ['postponed with no close date', 'POSTPONED', null, false],
    ['postponed with a recent close date', 'POSTPONED', '2026-12-24', false],
    ['withdrawn', 'WITHDRAWN', '2026-12-24', false],
  ] as const)('%s', (_name, status, closeDate, expected) => {
    expect(inRereadWindow({ status, closeDate }, NOW)).toBe(expected);
  });

  it('counts days on the India calendar', () => {
    // 00:30 IST on 27 Dec: 19 Dec is now 8 days ago.
    expect(inRereadWindow({ status: 'CLOSED', closeDate: '2026-12-19' }, new Date('2026-12-26T19:00:00Z'))).toBe(false);
  });
});

const ipo = (id: string, status: string, closeDate: string): RereadIpoRow => ({
  id, companyName: id, slug: id, segment: 'SME', status, closeDate, listingDate: null, openDate: null, purgeInputs: null,
});
const rhp = (ipoId: string): StoredReadDocument => ({
  ipoId, type: 'RHP', extractionStatus: 'COMPLETED', purgedUnread: false, sha256: 'a'.repeat(64),
  recordedVersion: 'extract_filing.py@2026-09-26', documentId: `${ipoId}-rhp`, isActive: true,
});

function select(requested: string[] = [], present = true) {
  const ipos = [ipo('recent', 'CLOSED', '2026-12-22'), ipo('old', 'LISTED', '2026-12-01')];
  return selectRereadCandidates(ipos, new Map(ipos.map((i) => [i.id, [rhp(i.id)]])), {
    now: NOW,
    requested: new Set(requested),
    fileState: () => ({ kind: present ? 'present' : 'absent' }) as never,
  });
}

describe('D177: the selection marks older IPOs and keeps them pending', () => {
  it('keeps an older IPO in the pending list (its files are held as before) but marks it outside the window', () => {
    const flags = Object.fromEntries(select().candidates.map((c) => [c.id, c.outsideRereadWindow]));
    expect(flags).toEqual({ recent: false, old: true });
  });

  it('takes a named older IPO as if it were current', () => {
    const old = select(['old']).candidates.find((c) => c.id === 'old')!;
    expect(old).toMatchObject({ requested: true, outsideRereadWindow: false });
  });

  it('downloads a purged final filing again only for an IPO in the window or a named one', () => {
    expect(select([], false).purgedCurrent!.map((p) => p.ipoId)).toEqual(['recent']);
    expect(select(['old'], false).purgedCurrent!.map((p) => p.ipoId).sort()).toEqual(['old', 'recent']);
  });
});

describe('D177: the re-read drain', () => {
  it('reads a named older IPO first and whole, and never an unnamed one', async () => {
    const read: Array<[string, boolean | undefined]> = [];
    const base = { companyName: 'x', slug: 'x', segment: 'SME', purgeDueAt: null };
    const deps: CurrentRereadDrainDeps = {
      loadCandidates: async () => ({
        skippedNoFile: 0, skippedNoFileIds: [], unknownFile: 0, unknownFileCauses: [],
        candidates: [
          { ...base, id: 'older', outsideRereadWindow: true },
          { ...base, id: 'listed-long-ago-close', justClosed: true, outsideRereadWindow: true },
          { ...base, id: 'open', upcomingOrOpen: true, outsideRereadWindow: false },
          { ...base, id: 'named', requested: true, outsideRereadWindow: false },
        ],
      }),
      visits: (current) => current.map((c) => ({ ipo: c, finalsOnly: true })),
      acquireLock: async () => vi.fn(async () => {}),
      buildPersistDeps: () => ({}) as never,
      readLedger: { load: async () => [], add: async () => {} },
      persist: async (target, persistDeps) => {
        read.push([target.id, persistDeps.spawnBudget!.finalsOnly]);
        return { spawned: 1 } as never;
      },
      now: () => NOW.getTime(),
    };
    await drainCurrentRereads(deps);
    expect(read).toEqual([['named', false], ['open', true]]);
  });
});

const fakeRedis = () => {
  const hash = new Map<string, string>();
  return {
    hash,
    hset: vi.fn(async (_k: string, f: string, v: string) => { hash.set(f, v); return 1; }),
    hget: vi.fn(async (_k: string, f: string) => hash.get(f) ?? null),
    hgetall: vi.fn(async () => Object.fromEntries(hash)),
    hdel: vi.fn(async (_k: string, f: string) => Number(hash.delete(f))),
    expire: vi.fn(async () => 1),
  };
};

describe('D177: a named re-read request', () => {
  it('lasts a week from when that IPO was named, whatever is named later', async () => {
    const redis = fakeRedis();
    await requestReread(redis, 'id-1', NOW.getTime() - 8 * 86_400_000);
    await requestReread(redis, 'id-2', NOW.getTime());
    expect(redis.expire).toHaveBeenCalledWith(REREAD_REQUEST_KEY, 7 * 86_400);
    expect([...(await loadRequestedRereads(redis, NOW.getTime()))]).toEqual(['id-2']);
  });

  it('reads as no request when Redis fails', async () => {
    const redis = { hgetall: vi.fn(async () => { throw new Error('down'); }) };
    expect((await loadRequestedRereads(redis as never)).size).toBe(0);
  });
});
