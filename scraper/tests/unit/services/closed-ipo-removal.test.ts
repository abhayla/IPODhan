import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { closedRemovalVerdict, oneMonthBefore } from '../../../src/services/closed-ipo-removal.js';
import { decideIpoPurge, purgeIpoDocuments, type IpoPurgeInputs } from '../../../src/services/document-store.js';

const TODAY = '2026-12-31';
const NOW = new Date('2026-12-31T06:00:00Z');
const verdict = (closeDate: string | null, status = 'LISTED') => closedRemovalVerdict({ closeDate, status, todayIst: TODAY });
/** Every hold at once: no stored text, unread, re-read waiting, read a moment ago. */
const held = (closeDate: string | null, extra: Partial<IpoPurgeInputs> = {}): IpoPurgeInputs => ({
  closeDate, status: 'LISTED', withdrawn: false, unreadCount: 1, textlessCount: 1,
  latestExtractedAt: NOW, documentCount: 2, unextractedCount: 1, rereadPending: true, ...extra,
});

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
    ['no close date', null, 'UPCOMING', 'keep_no_close_date'],
    ['close date ahead', '2027-01-02', 'UPCOMING', 'keep_future_close'],
  ])('never deletes: %s', (_name, close, status, reason) => {
    // Read 60 days ago with nothing else holding it: the 30-day cap alone would have taken it.
    const inputs = held(close, {
      status, unreadCount: 0, textlessCount: 0, unextractedCount: 0, rereadPending: false,
      latestExtractedAt: new Date('2026-11-01T00:00:00Z'),
    });
    expect(decideIpoPurge(inputs, { now: NOW })).toEqual({ purge: false, reason });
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
