import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { closedRemovalVerdict, oneMonthBefore } from '../../../src/services/closed-ipo-removal.js';
import { decideIpoPurge, purgeIpoDocuments, type IpoPurgeInputs } from '../../../src/services/document-store.js';

const TODAY = '2026-12-31';
const NOW = new Date('2026-12-31T06:00:00Z');
/** The exchange showed the share trading on 1 Dec, long after every old date used below. */
const TRADED = { listingDate: '2025-01-01', tradedDay: '2026-12-01' };
const NO_TRADE = { listingDate: null, tradedDay: null };
const verdict = (closeDate: string | null, status = 'LISTED', proof: { listingDate: string | null; tradedDay: string | null } = TRADED) =>
  closedRemovalVerdict({ closeDate, openDate: null, status, postponedDay: null, todayIst: TODAY, ...proof });
/** Every hold at once: no stored text, unread, re-read waiting, read a moment ago. */
const held = (closeDate: string | null, extra: Partial<IpoPurgeInputs> = {}): IpoPurgeInputs => ({
  closeDate, status: 'LISTED', withdrawn: false, unreadCount: 1, textlessCount: 1,
  latestExtractedAt: NOW, documentCount: 2, unextractedCount: 1, rereadPending: true, ...TRADED, ...extra,
});

/** Every ordering of the four timetable days, oldest first; all are over one month before TODAY. */
const DAYS = ['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01'];
const orders = (items: string[]): string[][] =>
  items.length <= 1 ? [items] : items.flatMap((x, i) => orders([...items.slice(0, i), ...items.slice(i + 1)]).map((r) => [x, ...r]));
const TIMETABLES = orders(DAYS).map(([openDate, closeDate, listingDate, postponedDay]) => ({ openDate, closeDate, listingDate, postponedDay }));
const ENDED = ['LISTED', 'CLOSED'];

describe('D292: one calendar month after close', () => {
  it('clamps to the last day of a shorter month', () => {
    expect(oneMonthBefore('2026-12-31')).toBe('2026-11-30');
    expect(oneMonthBefore('2027-03-31')).toBe('2027-02-28');
    expect(oneMonthBefore('2027-01-15')).toBe('2026-12-15');
  });

  it('closed one month and a day ago goes; one month or less keeps the old rule', () => {
    expect(verdict('2026-11-29')).toBe('remove');
    expect(verdict('2026-11-30')).toBe('within_month');
    expect(decideIpoPurge(held('2026-11-29'), { now: NOW })).toEqual({ purge: true, reason: 'closed_over_one_month' });
    expect(decideIpoPurge(held('2026-11-30'), { now: NOW }).purge).toBe(false);
  });

  it.each([
    ['postponed', '2026-01-01', 'POSTPONED', 'keep_postponed'],
    ['no close date', null, 'LISTED', 'keep_no_close_date'],
    ['close date ahead', '2027-01-02', 'CLOSED', 'keep_future_close'],
  ])('never deletes: %s', (_name, close, status, reason) => {
    // Read 60 days ago with nothing else holding it: the 30-day cap alone would have taken it.
    const inputs = held(close, {
      status, unreadCount: 0, textlessCount: 0, unextractedCount: 0, rereadPending: false,
      latestExtractedAt: new Date('2026-11-01T00:00:00Z'),
    });
    expect(decideIpoPurge(inputs, { now: NOW })).toEqual({ purge: false, reason });
  });

  // Test case 8: the IPO's own state must say it has ended, and its dates must agree.
  it.each(['UPCOMING', 'OPEN', 'DELISTED', ''])('never deletes while the state does not say ended: "%s"', (status) => {
    expect(verdict('2025-12-31', status)).toBe('keep_state_not_ended');
    expect(decideIpoPurge(held('2025-12-31', { status, rereadPending: false }), { now: NOW })).toEqual({
      purge: false,
      reason: 'keep_state_not_ended',
    });
  });

  it('never deletes an open IPO on its closing day, by the 7-day rule either', () => {
    const inputs = held(TODAY, {
      status: 'OPEN', unreadCount: 0, textlessCount: 0, unextractedCount: 0, rereadPending: false,
      latestExtractedAt: new Date('2026-12-23T00:00:00Z'),
    });
    expect(decideIpoPurge(inputs, { now: NOW })).toEqual({ purge: false, reason: 'keep_state_not_ended' });
  });

  describe.each(ENDED)('every order of open, close, listing and postponed days, status %s', (status) => {
    it.each(TIMETABLES)('no trading proof keeps the files: %o', (t) => {
      for (const postponedDay of [t.postponedDay, null]) {
        expect(closedRemovalVerdict({ ...t, postponedDay, status, tradedDay: null, todayIst: TODAY })).not.toBe('remove');
      }
    });

    it.each(TIMETABLES)('trading after every day removes, unless open is after close: %o', (t) => {
      const got = closedRemovalVerdict({ ...t, status, tradedDay: '2026-11-01', todayIst: TODAY });
      expect(got).toBe(t.openDate > t.closeDate ? 'keep_dates_disagree' : 'remove');
    });

    it.each(TIMETABLES)('trading no later than the postponement, or before listing, is no proof: %o', (t) => {
      for (const tradedDay of [t.postponedDay, t.listingDate]) {
        const counts = tradedDay >= t.listingDate && tradedDay > t.postponedDay;
        const got = closedRemovalVerdict({ ...t, status, tradedDay, todayIst: TODAY });
        if (!counts) expect(got).not.toBe('remove');
      }
      expect(closedRemovalVerdict({ ...t, status, tradedDay: '2026-06-30', todayIst: TODAY })).not.toBe('remove');
    });
  });

  it('proof needs a listing date on the row and a trading day that has happened', () => {
    expect(verdict('2026-11-29', 'LISTED', { listingDate: null, tradedDay: '2026-12-01' })).toBe('keep_no_trade_proof');
    expect(verdict('2026-11-29', 'LISTED', { listingDate: '2026-12-01', tradedDay: '2027-01-02' })).toBe('keep_no_trade_proof');
    expect(verdict('2026-11-29', 'LISTED', NO_TRADE)).toBe('keep_no_trade_proof');
    expect(verdict('2026-11-29', 'CLOSED')).toBe('remove');
    expect(verdict('2026-11-30', 'CLOSED', NO_TRADE)).toBe('within_month');
    expect(decideIpoPurge(held('2026-11-29', { ...NO_TRADE, rereadPending: false }), { now: NOW })).toEqual({
      purge: false,
      reason: 'keep_no_trade_proof',
    });
  });

  it('a relaunched IPO whose open date is after the stored close date is kept, whatever its state', () => {
    const relaunch = { closeDate: '2026-01-10', openDate: '2026-12-28', status: 'CLOSED', postponedDay: null, todayIst: TODAY, ...TRADED };
    expect(closedRemovalVerdict(relaunch)).toBe('keep_dates_disagree');
    expect(decideIpoPurge(held('2026-01-10', { status: 'CLOSED', openDate: '2026-12-28' }), { now: NOW })).toEqual({
      purge: false,
      reason: 'keep_dates_disagree',
    });
  });

  it('withdrawn keeps the purge rule it had', () => {
    expect(verdict('2026-01-01', 'WITHDRAWN')).toBe('withdrawn');
    expect(decideIpoPurge(held('2026-01-01', { withdrawn: true, status: 'WITHDRAWN' }), { now: NOW }).purge).toBe(false);
  });
});

describe('the purge deletes only a folder of the store', () => {
  let storeDir: string;
  beforeEach(async () => {
    storeDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'd292-'));
  });
  afterEach(async () => {
    await fsp.rm(storeDir, { recursive: true, force: true });
  });

  it('removes a symlinked IPO folder as a link, never what it points to', async () => {
    const outside = await fsp.mkdtemp(path.join(os.tmpdir(), 'd292-outside-'));
    await fsp.writeFile(path.join(outside, 'keep.pdf'), 'x');
    const id = '11111111-1111-4111-8111-111111111111';
    await fsp.symlink(outside, path.join(storeDir, id));
    await purgeIpoDocuments(id, storeDir);
    expect(fs.existsSync(path.join(outside, 'keep.pdf'))).toBe(true);
    await fsp.rm(outside, { recursive: true, force: true });
  });
});
