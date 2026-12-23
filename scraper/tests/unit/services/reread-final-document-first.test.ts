/**
 * E-rhp-missing-upcoming: a re-read cycle has about three slots, so an upcoming or open IPO's final
 * offer document is read before any IPO's drafts and adverts. Otherwise one IPO's older documents take
 * every slot and the next IPO's final prospectus waits past its opening day.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@ipodhan/shared', () => ({ db: { execute: vi.fn() } }));

import { rereadVisits, type RereadCandidate } from '../../../src/services/document-cycle.js';

const candidate = (id: string, over: Partial<RereadCandidate> = {}): RereadCandidate => ({
  id, companyName: id, slug: id, segment: 'MAINBOARD', purgeDueAt: null, ...over,
});
const visits = (...list: RereadCandidate[]) =>
  rereadVisits(list, new Map(list.map((c) => [c.id, c]))).map((v) => `${v.ipo.id}:${v.finalsOnly ? 'final' : 'all'}`);

describe('rereadVisits', () => {
  it("offers every current IPO's final document before any IPO's other documents", () => {
    expect(visits(
      candidate('open-a', { upcomingOrOpen: true }),
      candidate('oswal', { upcomingOrOpen: true }),
      candidate('closed'),
    )).toEqual(['open-a:final', 'oswal:final', 'open-a:all', 'oswal:all', 'closed:all']);
  });

  it("offers a just listed IPO's final document with the current ones, not older closed IPOs'", () => {
    expect(visits(candidate('listed', { justClosed: true }), candidate('old'))).toEqual(['listed:final', 'listed:all', 'old:all']);
  });

  it('takes the latest closed first among just listed IPOs', () => {
    expect(visits(
      candidate('earlier', { justClosed: true, closeDate: new Date('2026-12-15T00:00:00Z') }),
      candidate('later', { justClosed: true, closeDate: new Date('2026-12-24T00:00:00Z') }),
    ).slice(0, 2)).toEqual(['later:final', 'earlier:final']);
  });

  it('keeps files about to be purged ahead of the finals pass', () => {
    expect(visits(
      candidate('expiring', { purgeImminent: true }),
      candidate('oswal', { upcomingOrOpen: true }),
    )).toEqual(['expiring:all', 'oswal:final', 'oswal:all']);
  });
});
