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
  rereadVisits,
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
    closeDate, status, withdrawn: false, unreadCount: 0, textlessCount: 0, latestExtractedAt,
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
    const dying = ipo('closed-dying', 'CLOSED', '2026-11-22', '2026-11-24', '2026-11-23T01:00:00Z');
    const expired = ipo('closed-expired', 'LISTED', '2026-11-21', '2026-11-23', '2026-11-10T01:00:00Z');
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

  // The page hides figures no final document confirms until 30 days after listing, so those reads go first.
  it('E-final-doc-years-missing: an IPO listed in the last 30 days counts as just closed, an older one not', () => {
    const airpro = { ...ipo('airpro', 'LISTED', '2026-11-27', '2026-12-01', '2026-12-18T01:00:00Z'), listingDate: '2026-12-04' };
    const foodlink = ipo('foodlink-no-listing-date', 'LISTED', '2026-11-26', '2026-11-30', '2026-12-18T01:00:00Z');
    const day30 = { ...ipo('day-30', 'LISTED', '2026-11-22', '2026-11-24', '2026-12-18T01:00:00Z'), listingDate: '2026-11-23' };
    const day31 = { ...ipo('day-31', 'LISTED', '2026-11-22', '2026-11-24', '2026-12-18T01:00:00Z'), listingDate: '2026-11-22' };
    expect(select([airpro, foodlink, day30, day31]).map((c) => [c.id, c.justClosed])).toEqual([
      ['airpro', true], ['foodlink-no-listing-date', true], ['day-30', true], ['day-31', false],
    ]);
  });

  it('a recently listed IPO final document is offered before an older closed IPO that purges sooner', () => {
    const airpro = { ...ipo('airpro', 'LISTED', '2026-11-27', '2026-12-01', '2026-12-20T01:00:00Z'), listingDate: '2026-12-04' };
    const older = { ...ipo('older', 'LISTED', '2026-11-22', '2026-11-24', '2026-12-01T01:00:00Z'), listingDate: '2026-11-01' };
    const picked = select([older, airpro]);
    const byId = new Map(picked.map((c) => [c.id, c]));
    expect(rereadVisits(orderForRereads(picked, byId), byId).map((v) => `${v.ipo.id}:${v.finalsOnly}`)[0]).toBe('airpro:true');
  });

  it('a recently listed IPO takes a capped out-of-window pick ahead of older IPOs that purge sooner', () => {
    const airpro = { ...ipo('airpro', 'LISTED', '2026-11-27', '2026-12-01', '2026-12-20T01:00:00Z'), listingDate: '2026-12-04' };
    const older = ['a', 'b', 'c', 'd'].map((n) =>
      ({ ...ipo(`older-${n}`, 'LISTED', '2026-11-22', '2026-11-24', '2026-11-30T01:00:00Z'), listingDate: '2026-11-01' }));
    const plan = planRereadPasses([], select([...older, airpro]));
    expect(plan.outOfWindow.map((c) => c.id)[0]).toBe('airpro');
  });

  it('out of the live window, the capped picks are the upcoming IPOs, not the closed ones', () => {
    const plan = planRereadPasses([], select([closedA, closedB, later, oswal, shriram]));
    expect(plan.outOfWindow.map((c) => c.id)).toEqual(['oswal-cables', 'shriram-food-industry', 'upcoming-later']);
    expect(plan.outOfWindow.some((c) => 'openDate' in c || 'upcomingOrOpen' in c || 'upcoming' in c || 'justClosed' in c || 'purgeImminent' in c)).toBe(false);
  });
});
