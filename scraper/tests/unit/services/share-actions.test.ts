/**
 * Bonus issues and splits after listing (row E-price-bonus-split). Every fixture is real exchange data: lines of the
 * NSE daily price and `bc` files and rows of BSE's corporate action list. Orient Technologies issued 1 bonus share for
 * 10 (ex 5 Jan 2026), too small to be told from a price move by the price files.
 */
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { priceSinceListing, type DailyClose } from '@ipodhan/shared/utils/price-since-listing';
import { describeShareAction } from '@ipodhan/shared/utils/share-action';
import { servedCurrentQuotes } from '@ipodhan/shared/utils/current-quote';
import { parseDailyFile } from '../../../src/services/listing-day-price.js';
import { fetchBseActions, fetchNseActions, parseBseActions, parseNseActions, type ActionRead } from '../../../src/scrapers/share-action-source.js';
import {
  MAX_DAY_FAILURES, NSE_FILES_PER_RUN, firstActionSinceListing, needsShareActions, runShareActions, type ShareActionCandidate, type ShareActionDeps,
} from '../../../src/scrapers/share-action-step.js';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import { shareActionDeps } from '../../../src/services/share-action-store.js';
import { reworkDayPrices } from '../../../src/services/daily-close-store.js';

const fixture = (name: string) => readFileSync(new URL(`../../fixtures/share-actions/${name}`, import.meta.url), 'utf8');
const bse = () => parseBseActions(JSON.parse(fixture('bse-actions.json')))!;
const nse = () => parseNseActions(fixture('nse-bc-rows.csv'))!;

function orientCloses(): DailyClose[] {
  return ['20260102', '20260105'].map((day) => {
    const row = parseDailyFile(fixture(`nse-orienttech-${day}.csv`), 'NSE')![0];
    return { date: row.date, exchange: 'NSE', high: row.high, low: row.low, close: row.close, prevClose: row.prevClose, volume: row.volume! };
  });
}

const orient: ShareActionCandidate = {
  id: 'orient', slug: 'orient-technologies', listingDate: '2024-08-28', symbol: 'ORIENTTECH', bseScripCode: '544235',
  listingExchanges: ['NSE', 'BSE'], storedExDate: null, storedNote: null, issuePrice: 206, hasDailyCloses: true,
};

describe('describeShareAction', () => {
  it.each([
    ['BONUS 1:10', 'Bonus issue 1:10'],
    ['Bonus issue 3:1', 'Bonus issue 3:1'],
    ['FVSPLT FRM RS 10 TO RE 1', 'Share split (face value ₹10 to ₹1)'],
    ['Stock  Split From Rs.10/- to Rs.2/-', 'Share split (face value ₹10 to ₹2)'],
    ['Consolidation of Shares', 'Share consolidation'],
  ])('%s', (purpose, note) => expect(describeShareAction(purpose)).toBe(note));

  it.each(['SCH AGMT-BONUS NCRPS 4:1', 'INTEREST PAYMENT', 'Final Dividend - Rs. - 1.6000', 'Right Issue of Equity Shares'])(
    'ignores %s', (purpose) => expect(describeShareAction(purpose)).toBeNull());
});

describe('what a reader is served after a bonus', () => {
  const action = { exDate: '2026-01-05', note: 'Bonus issue 1:10' };
  const ipo = { listingDate: '2024-08-28', issuePrice: 206, today: '2026-01-05' };

  it('the price files alone show a small bonus as an ordinary move', () => {
    expect(priceSinceListing(orientCloses(), ipo)).toMatchObject({ issuePrice: 206, previousClose: 447.6, dayChange: -6.7 });
  });

  it('with the action: the price stays, every comparison across the ex-date is blank', () => {
    const view = priceSinceListing(orientCloses(), { ...ipo, shareAction: action })!;
    expect(view).toMatchObject({
      close: 440.9, issuePrice: null, changeSinceIssuePercent: null, sinceListing: null, chart: null,
      previousClose: null, dayChange: null, dayChangePercent: null, shareAction: action,
    });
  });

  it('a day before the ex-date is still compared', () => {
    const view = priceSinceListing(orientCloses().slice(0, 1), { ...ipo, today: '2026-01-02', shareAction: action })!;
    expect(view).toMatchObject({ issuePrice: 206, shareAction: null });
  });

  it('blanks the range, change since issue and chart of an otherwise complete history', () => {
    const rows: DailyClose[] = [
      { date: '2026-12-17', exchange: 'BSE', high: 194.5, low: 175.1, close: 193, prevClose: 0, volume: 3344589 },
      { date: '2026-12-18', exchange: 'BSE', high: 196.7, low: 187.85, close: 190.7, prevClose: 193, volume: 537201 },
    ];
    const listed = { listingDate: '2026-12-17', issuePrice: 179, today: '2026-12-18' };
    expect(priceSinceListing(rows, listed)!.chart).toHaveLength(2);
    expect(priceSinceListing(rows, { ...listed, shareAction: { exDate: '2026-12-18', note: 'Bonus issue 1:10' } }))
      .toMatchObject({ chart: null, sinceListing: null, changeSinceIssuePercent: null, issuePrice: null });
  });

  it('no current price or gain is served from the ex-date, and both are served before it', () => {
    const row = { currentPriceNse: 440.9, currentPriceNseAsOf: '2026-01-05T10:00:00Z', currentGainPercent: '114.03' };
    const now = new Date('2026-01-05T10:05:00Z');
    expect(servedCurrentQuotes({ ...row, shareActionExDate: '2026-01-05' }, now)).toMatchObject({ price: null, priceNse: null, gainPercent: null });
    expect(servedCurrentQuotes({ ...row, shareActionExDate: '2026-01-06' }, now)).toMatchObject({ price: 440.9, gainPercent: 114.03 });
    expect(servedCurrentQuotes({ ...row, shareActionExDate: null }, now).price).toBe(440.9);
  });
});

describe('the exchange corporate action data', () => {
  it('reads the NSE bc file rows and the BSE list, leaving out everything that keeps the share count', () => {
    expect(nse()).toContainEqual({ exchange: 'NSE', code: 'ORIENTTECH', exDate: '2026-01-05', note: 'Bonus issue 1:10' });
    expect(nse().map((a) => a.code)).not.toContain('10IIFL29');
    expect(bse()).toContainEqual({ exchange: 'BSE', code: '544808', exDate: '2026-09-28', note: 'Bonus issue 1:1' });
    expect(bse().map((a) => a.code)).not.toContain('531878');
  });

  it('matches BSE by scrip code, NSE by symbol only for an NSE listing, and only after listing', () => {
    expect(firstActionSinceListing(orient, nse())!.exDate).toBe('2026-01-05');
    expect(firstActionSinceListing({ ...orient, listingExchanges: ['BSE'] }, nse())).toBeNull();
    expect(firstActionSinceListing({ ...orient, listingDate: '2026-01-05' }, nse())).toBeNull();
    expect(firstActionSinceListing({ ...orient, symbol: null, bseScripCode: '544808' }, bse())!.note).toBe('Bonus issue 1:1');
  });

  it('takes the bc file out of the day PR zip', async () => {
    const zip = zipOf([['an02012026.txt', 'announcements'], ['Bc020126.csv', fixture('nse-bc-rows.csv')]]);
    const read = await fetchNseActions('2026-01-02', async (url) => {
      expect(url).toBe('https://nsearchives.nseindia.com/archives/equities/bhavcopy/pr/PR020126.zip');
      return new Response(new Uint8Array(zip));
    });
    expect(read).toEqual({ state: 'ok', actions: nse() });
  });
});

function zipOf(files: Array<[string, string]>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of files) {
    const data = deflateRawSync(Buffer.from(text));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), data);
    central.push(entry, Buffer.from(name));
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

describe('needsShareActions', () => {
  it('keeps an IPO older than 400 days while its daily history is kept (bonus 495 days after listing)', () => {
    expect(needsShareActions(orient, '2026-01-05')).toBe(true);
    expect(needsShareActions({ ...orient, hasDailyCloses: false }, '2026-01-05')).toBe(false);
    expect(needsShareActions({ listingDate: '2025-12-01', hasDailyCloses: false }, '2026-01-05')).toBe(true);
  });
});

describe('the stored end-of-day block', () => {
  it('is worked with the action, so no range or previous close spans two share bases', async () => {
    const writeDayPrices = vi.fn();
    const repository = { findDailyCloses: async () => orientCloses(), writeDayPrices } as never;
    const subject = { id: 'orient', listingDate: '2026-01-02', issuePrice: 206, shareActionExDate: null, shareActionNote: null };
    await reworkDayPrices(repository, subject, '2026-01-05');
    expect(writeDayPrices.mock.calls[0][1].previousClose).toBe(447.6);
    await reworkDayPrices(repository, { ...subject, shareActionExDate: '2026-01-05', shareActionNote: 'Bonus issue 1:10' }, '2026-01-05');
    expect(writeDayPrices.mock.calls[1][1]).toMatchObject({ previousClose: null, sinceListing: null });
  });
});

function harness(over: Partial<ShareActionDeps> = {}, cursor: string | null = '2025-12-31') {
  const saved: string[] = [];
  const cursors: string[] = [];
  const days: string[] = [];
  const value: ShareActionDeps = {
    bse: async () => ({ state: 'ok', actions: [] }),
    nse: async (day): Promise<ActionRead> => { days.push(day); return { state: 'ok', actions: nse() }; },
    readCursor: async () => cursor,
    writeCursor: async (day) => { cursors.push(day); },
    save: async (c, a) => { saved.push(a ? `${c.slug} ${a.exDate} ${a.note}` : `${c.slug} cleared`); },
    noteFailedDay: async () => 1,
    ...over,
  };
  return { value, saved, cursors, days };
}

describe('runShareActions', () => {
  const deps = harness;

  it('records the action once and re-reads the last ten days', async () => {
    const d = deps();
    const summary = await runShareActions([orient], '2026-01-05', d.value);
    expect(d.saved).toEqual(['orient-technologies 2026-01-05 Bonus issue 1:10']);
    expect(summary.errors).toEqual([]);
    expect(d.days[0]).toBe('2025-12-26');
    expect(d.cursors).toEqual(['2026-01-05']);
    const again = deps();
    await runShareActions([{ ...orient, storedExDate: '2026-01-05', storedNote: 'Bonus issue 1:10' }], '2026-01-05', again.value);
    expect(again.saved).toEqual([]);
  });

  it('walks forward from the listing date when no day has been read', async () => {
    const d = deps({}, null);
    await runShareActions([orient], '2026-01-05', d.value);
    expect(d.days[0]).toBe('2024-08-28');
    expect(d.days).toHaveLength(NSE_FILES_PER_RUN);
    expect(d.cursors).toEqual([d.days[d.days.length - 1]]);
  });

  it('stops before a day it could not read, and keeps the cursor when a write fails', async () => {
    const stopped = deps({ nse: async (day) => (day === '2026-01-02' ? { state: 'failed', reason: 'HTTP 503' } : { state: 'absent' }) });
    const summary = await runShareActions([orient], '2026-01-05', stopped.value);
    expect(stopped.cursors).toEqual(['2026-01-01']);
    expect(summary.errors).toEqual(['HTTP 503']);
    const unsaved = deps({ save: async () => { throw new Error('write refused'); } });
    await runShareActions([orient], '2026-01-05', unsaved.value);
    expect(unsaved.cursors).toEqual([]);
  });
});

describe('a day file that never reads (review PR2104 W1)', () => {
  const bad = async (day: string): Promise<ActionRead> =>
    day === '2026-01-01' ? { state: 'failed', reason: 'no bc file' } : { state: 'ok', actions: day >= '2026-01-02' ? nse() : [] };

  it('holds the walk at it at first, and passes it once it has failed on enough days', async () => {
    const early = harness({ nse: bad, noteFailedDay: async () => MAX_DAY_FAILURES - 1 });
    await runShareActions([orient], '2026-01-05', early.value);
    expect(early.cursors).toEqual(['2025-12-31']);
    const later = harness({ nse: bad, noteFailedDay: async () => MAX_DAY_FAILURES });
    const summary = await runShareActions([orient], '2026-01-05', later.value);
    expect(later.cursors).toEqual(['2026-01-05']);
    expect(later.saved).toEqual(['orient-technologies 2026-01-05 Bonus issue 1:10']);
    expect(summary.skippedDays).toEqual(['no bc file']);
  });
});

describe('an exchange that stops answering with data (review PR2104 W2)', () => {
  it('an empty BSE list is a failed read, not a day with no actions', async () => {
    const read = await fetchBseActions('2026-01-01', '2026-02-01', async () => new Response('[]'));
    expect(read.state).toBe('failed');
  });

  it('no NSE file for a week is reported', async () => {
    const d = harness({ nse: async () => ({ state: 'absent' }) });
    const summary = await runShareActions([orient], '2026-01-05', d.value);
    expect(summary.errors.join()).toMatch(/no NSE action file/);
  });
});

describe('an action the exchange moves or withdraws (review PR2104 W3)', () => {
  const bonus = (exDate: string) => ({ exchange: 'NSE' as const, code: 'ORIENTTECH', exDate, note: 'Bonus issue 1:10' });
  const stored = { ...orient, storedExDate: '2026-01-09', storedNote: 'Bonus issue 1:10' };

  it('a cancelled action still to come is cleared once both exchanges were read', async () => {
    const d = harness({ nse: async () => ({ state: 'ok', actions: [] }) });
    const summary = await runShareActions([stored], '2026-01-05', d.value);
    expect(d.saved).toEqual(['orient-technologies cleared']);
    expect(summary.cleared).toEqual(['orient-technologies']);
  });

  it('is kept when an exchange that lists the IPO could not be read, and once its ex-date has come', async () => {
    const d = harness({ bse: async () => ({ state: 'failed', reason: 'HTTP 503' }), nse: async () => ({ state: 'ok', actions: [] }) });
    await runShareActions([stored], '2026-01-05', d.value);
    expect(d.saved).toEqual([]);
    const past = harness({ nse: async () => ({ state: 'ok', actions: [] }) });
    await runShareActions([stored], '2026-01-09', past.value);
    expect(past.saved).toEqual([]);
  });

  it('a postponed date wins over the old one still printed in older files', async () => {
    const d = harness({ nse: async (day) => ({ state: 'ok', actions: [bonus(day < '2026-01-02' ? '2026-01-09' : '2026-01-16')] }) });
    await runShareActions([stored], '2026-01-05', d.value);
    expect(d.saved).toEqual(['orient-technologies 2026-01-16 Bonus issue 1:10']);
  });

  it('an old date that has since passed is not taken back from old files', async () => {
    const d = harness({ nse: async (day) => ({ state: 'ok', actions: [bonus(day < '2026-01-02' ? '2026-01-05' : '2026-01-16')] }) });
    await runShareActions([orient], '2026-01-08', d.value);
    expect(d.saved).toEqual(['orient-technologies 2026-01-16 Bonus issue 1:10']);
  });
});

describe('every change of share basis (review PR2104 W4)', () => {
  // "Reduction of Capital " is BSE's own wording, trailing space included (scrip 531775, ex 6 Mar 2026).
  it('a capital reduction blanks the comparisons too', () => {
    expect(describeShareAction('Reduction of Capital ')).toBe('Capital reduction');
    expect(parseBseActions([{ scrip_code: 531775, Purpose: 'Reduction of Capital ', exdate: '20260306' }]))
      .toEqual([{ exchange: 'BSE', code: '531775', exDate: '2026-03-06', note: 'Capital reduction' }]);
  });

  // Bosch, ex 23 Dec 2026: a bonus and a split on the same day, in BSE's list and in NSE's bc file.
  const bosch = { ...orient, slug: 'bosch', symbol: 'BOSCHLTD', bseScripCode: '500530' };
  const split = { exchange: 'NSE' as const, code: 'BOSCHLTD', exDate: '2026-12-23', note: 'Share split (face value ₹10 to ₹2)' };
  const issue = { exchange: 'BSE' as const, code: '500530', exDate: '2026-12-23', note: 'Bonus issue 3:1' };
  const both = 'Bonus issue 3:1 and share split (face value ₹10 to ₹2)';

  it('names a same-day bonus and split together', () => {
    expect(firstActionSinceListing(bosch, [split, issue, { ...issue, exchange: 'NSE', code: 'BOSCHLTD' }])!.note).toBe(both);
  });

  it('adds the second one to a stored note, and does not drop it when one exchange is unread', async () => {
    const add = harness({ bse: async () => ({ state: 'ok', actions: [issue] }) , nse: async () => ({ state: 'ok', actions: [split] }) });
    await runShareActions([{ ...bosch, storedExDate: '2026-12-23', storedNote: 'Bonus issue 3:1' }], '2026-12-23', add.value);
    expect(add.saved).toEqual([`bosch 2026-12-23 ${both}`]);
    const keep = harness({ bse: async () => ({ state: 'failed', reason: 'HTTP 503' }), nse: async () => ({ state: 'ok', actions: [split] }) });
    await runShareActions([{ ...bosch, storedExDate: '2026-12-23', storedNote: both }], '2026-12-23', keep.value);
    expect(keep.saved).toEqual([]);
  });
});

describe('a read or a write that only half happens (review PR2129)', () => {
  it('a bc file with its header and no rows is a failed read, so it cannot withdraw an action', async () => {
    const zip = zipOf([['Bc020126.csv', fixture('nse-bc-rows.csv').split('\n')[0] + '\n']]);
    const read = await fetchNseActions('2026-01-02', async () => new Response(new Uint8Array(zip)));
    expect(read.state).toBe('failed');
  });

  it('the action is not stored when the end-of-day block cannot be worked with it, so the next run tries again', async () => {
    const closes = vi.spyOn(ListingPerformanceRepository.prototype, 'findDailyCloses').mockRejectedValue(new Error('read timeout'));
    const held = vi.spyOn(ListingPerformanceRepository.prototype, 'isShareActionHeld').mockResolvedValue(false);
    const write = vi.spyOn(ListingPerformanceRepository.prototype, 'writeShareAction').mockResolvedValue(true);
    await expect(shareActionDeps({} as never).save(orient, { exDate: '2026-01-05', note: 'Bonus issue 1:10' })).rejects.toThrow('read timeout');
    expect(write).not.toHaveBeenCalled();
    closes.mockRestore();
    write.mockRestore();
    held.mockRestore();
  });

  it('a held share action is neither reworked nor stored, and is not reported as recorded', async () => {
    const held = vi.spyOn(ListingPerformanceRepository.prototype, 'isShareActionHeld').mockResolvedValue(true);
    const closes = vi.spyOn(ListingPerformanceRepository.prototype, 'findDailyCloses');
    const write = vi.spyOn(ListingPerformanceRepository.prototype, 'writeShareAction');
    expect(await shareActionDeps({} as never).save(orient, { exDate: '2026-01-05', note: 'Bonus issue 1:10' })).toBe(false);
    expect(closes).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    held.mockRestore();
    closes.mockRestore();
    write.mockRestore();
  });
});
