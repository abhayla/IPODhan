/**
 * E-doc-reread-order: the re-read queue reads upcoming and open IPOs before closed ones, soonest
 * opening first, without losing a closed IPO's file to the purge. Runs the real selection and order.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@ipodhan/shared', () => ({ db: { execute: vi.fn() } }));

import {
  selectRereadCandidates,
  orderForRereads,
  planRereadPasses,
  type StoredReadDocument,
  type RereadIpoRow,
} from '../../../src/services/document-cycle.js';
import type { StoredFileState } from '../../../src/services/document-store.js';

const NOW = new Date('2026-12-23T08:30:00Z'); // 14:00 IST, a document run

const ipo = (
  id: string,
  status: string,
  openDate: string | null,
  closeDate: string | null,
  latestExtractedAt: string | null
): RereadIpoRow => ({
  id, companyName: id, slug: id, segment: 'MAINBOARD', status, openDate, closeDate,
  purgeInputs: {
    closeDate, withdrawn: false, unreadCount: 0, textlessCount: 0, latestExtractedAt,
    documentCount: 1, unextractedCount: 0, eligible: true,
  },
});

const select = (rows: RereadIpoRow[], now: Date = NOW) => {
  const docs = new Map<string, StoredReadDocument[]>(rows.map((r) => [r.id, [{
    ipoId: r.id, type: 'RHP', extractionStatus: 'COMPLETED', purgedUnread: false,
    sha256: r.id.padEnd(64, '0'), recordedVersion: null,
  }]]));
  return selectRereadCandidates(rows, docs, {
    now, retentionDays: 7, maxRetentionDays: 30, storeDir: '/s',
    fileState: (): StoredFileState => ({ kind: 'present' }),
  }).candidates;
};
const order = (rows: RereadIpoRow[], now: Date = NOW) =>
  orderForRereads(rows, new Map(select(rows, now).map((c) => [c.id, c]))).map((r) => r.id);

describe('E-doc-reread-order: upcoming and open IPOs are re-read first', () => {
  const closedA = ipo('closed-a', 'CLOSED', '2026-12-16', '2026-12-18', '2026-12-18T10:00:00Z'); // purges 26 Dec
  const closedB = ipo('closed-b', 'LISTED', '2026-12-10', '2026-12-12', '2026-12-19T10:00:00Z'); // purges 27 Dec
  const oswal = ipo('oswal-cables', 'UPCOMING', '2026-12-28', '2026-12-30', '2026-12-22T10:00:00Z');
  const shriram = ipo('shriram-food-industry', 'UPCOMING', '2026-12-28', '2026-12-30', '2026-12-23T03:00:00Z');
  const later = ipo('upcoming-later', 'UPCOMING', '2027-01-04', '2027-01-06', '2026-12-18T10:00:00Z');
  const undated = ipo('upcoming-undated', 'UPCOMING', null, null, '2026-12-22T10:00:00Z');
  const open = ipo('open-now', 'OPEN', '2026-12-22', '2026-12-24', '2026-12-22T10:00:00Z');
  const queue = [closedA, closedB, later, undated, oswal, shriram, open];

  it('upcoming by opening date, then open, then closed by purge date', () => {
    expect(order(queue)).toEqual([
      'oswal-cables', 'shriram-food-industry', 'upcoming-later', 'upcoming-undated', 'open-now', 'closed-a', 'closed-b',
    ]);
  });

  it('a closed IPO at the 30-day hard cap is still read before them', () => {
    // Last read 23 Nov: the hard cap takes it at 00:00 UTC on 24 Dec.
    const dying = ipo('closed-dying', 'CLOSED', '2026-11-18', '2026-11-20', '2026-11-23T01:00:00Z');
    const expired = ipo('closed-expired', 'LISTED', '2026-11-01', '2026-11-03', '2026-11-10T01:00:00Z');
    expect(order([...queue, dying, expired]).slice(0, 3)).toEqual(['closed-expired', 'closed-dying', 'oswal-cables']);
  });

  it('a status left OPEN or UPCOMING after the close date counts as closed', () => {
    const stale = ipo('stale-open', 'OPEN', '2026-12-15', '2026-12-17', '2026-12-18T10:00:00Z');
    expect(order([stale, oswal])).toEqual(['oswal-cables', 'stale-open']);
  });

  it('the close day itself (IST) still counts as open', () => {
    const lastDay = ipo('last-day', 'OPEN', '2026-12-21', '2026-12-23', '2026-12-22T10:00:00Z');
    expect(order([closedA, oswal, lastDay])).toEqual(['oswal-cables', 'last-day', 'closed-a']);
  });

  it('marks an IPO closed within 14 days as just closed, and an older one not', () => {
    const old = ipo('closed-old', 'LISTED', '2026-11-30', '2026-12-02', '2026-12-18T01:00:00Z');
    expect(select([old, closedA]).map((c) => [c.id, c.justClosed])).toEqual([['closed-old', false], ['closed-a', true]]);
  });

  it('out of the live window, the capped picks are the upcoming IPOs, not the closed ones', () => {
    const plan = planRereadPasses([], select([closedA, closedB, later, oswal, shriram]));
    expect(plan.outOfWindow.map((c) => c.id)).toEqual(['oswal-cables', 'shriram-food-industry', 'upcoming-later']);
    expect(plan.outOfWindow.some((c) => 'openDate' in c || 'upcomingOrOpen' in c || 'upcoming' in c || 'justClosed' in c || 'purgeImminent' in c)).toBe(false);
  });
});
