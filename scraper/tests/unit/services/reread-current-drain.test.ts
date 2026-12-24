import { describe, it, expect, vi } from 'vitest';
import {
  drainCurrentRereads,
  isDrainQuietTime,
  CURRENT_REREAD_DRAIN_BUDGET_MS,
  CURRENT_REREAD_DRAIN_MAX_SPAWNS,
  type CurrentRereadDrainDeps,
} from '../../../src/services/current-reread-drain.js';
import { orderForRereads, rereadVisits, type RereadCandidate } from '../../../src/services/document-cycle.js';

// 16:30 IST on 25 Dec 2026: between data slots, outside both quiet windows.
const START = Date.parse('2026-12-25T11:00:00Z');

const candidate = (id: string, flags: Partial<RereadCandidate> = {}): RereadCandidate => ({
  id,
  companyName: id,
  slug: id,
  segment: 'SME',
  purgeDueAt: null,
  ...flags,
});

function harness(candidates: RereadCandidate[], perIpo: { spawns?: number; ms?: number; boxBusy?: boolean } = {}) {
  let clock = START;
  const read: Array<{ id: string; finalsOnly: boolean | undefined; phase: string | undefined }> = [];
  const release = vi.fn(async () => {});
  const deps: CurrentRereadDrainDeps = {
    loadCandidates: async () => ({ candidates, skippedNoFile: 0, skippedNoFileIds: [], unknownFile: 0, unknownFileCauses: [] }),
    visits: (current) => {
      const byId = new Map(current.map((c) => [c.id, c]));
      return rereadVisits(orderForRereads(current, byId), byId);
    },
    acquireLock: vi.fn(async () => release),
    buildPersistDeps: () => ({}) as never,
    persist: async (ipo, persistDeps) => {
      const budget = persistDeps.spawnBudget!;
      read.push({ id: ipo.id, finalsOnly: budget.finalsOnly, phase: budget.phase });
      const spawned = perIpo.spawns ?? 2;
      budget.remaining -= spawned;
      clock += perIpo.ms ?? 1000;
      return { spawned, persisted: spawned, failed: 0, boxBusy: perIpo.boxBusy } as never;
    },
    now: () => clock,
  };
  return { deps, read, release };
}

describe('OD-314: current IPOs are re-read between data slots', () => {
  it('reads upcoming, open and recently listed final documents, never an older closed IPO', async () => {
    const h = harness([
      candidate('old'),
      candidate('listed', { justClosed: true }),
      candidate('open', { upcomingOrOpen: true }),
    ]);
    const out = await drainCurrentRereads(h.deps);
    expect(h.read).toEqual([
      { id: 'open', finalsOnly: true, phase: 'rereads' },
      { id: 'listed', finalsOnly: true, phase: 'rereads' },
    ]);
    expect(out).toMatchObject({ outcome: 'read', ipos: 2, spawned: 4 });
    expect(h.release).toHaveBeenCalledTimes(1);
  });

  it('takes no lock when only older IPOs are pending', async () => {
    const h = harness([candidate('old')]);
    expect((await drainCurrentRereads(h.deps)).outcome).toBe('nothing_pending');
    expect(h.deps.acquireLock).not.toHaveBeenCalled();
  });

  const many = Array.from({ length: 10 }, (_, i) => candidate(`c${i}`, { upcomingOrOpen: true }));

  it('stops at the read cap', async () => {
    const h = harness(many);
    await drainCurrentRereads(h.deps);
    expect(h.read).toHaveLength(CURRENT_REREAD_DRAIN_MAX_SPAWNS / 2);
  });

  it('starts no new IPO once the time budget is spent', async () => {
    const h = harness(many, { spawns: 1, ms: CURRENT_REREAD_DRAIN_BUDGET_MS / 2 });
    await drainCurrentRereads(h.deps);
    expect(h.read).toHaveLength(2);
  });

  it('stops when another extractor holds the box', async () => {
    const h = harness(many, { spawns: 0, boxBusy: true });
    await drainCurrentRereads(h.deps);
    expect(h.read).toHaveLength(1);
  });

  it('does not read while another cycle holds the extraction lock', async () => {
    const h = harness(many);
    h.deps.acquireLock = async () => null;
    expect((await drainCurrentRereads(h.deps)).outcome).toBe('locked');
    expect(h.read).toHaveLength(0);
  });

  it('is off before the 09:45 opening check and the night closed-IPO wakes', () => {
    const at = (ist: string) => isDrainQuietTime(new Date(`2026-12-25T${ist}:00+05:30`));
    expect([at('09:00'), at('09:30'), at('09:45'), at('10:00'), at('21:30'), at('23:30'), at('00:30')])
      .toEqual([false, true, true, false, true, true, false]);
  });
});
