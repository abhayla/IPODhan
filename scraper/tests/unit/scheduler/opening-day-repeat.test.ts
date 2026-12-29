import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  openingDaySkipReason,
  markOpeningDayDone,
  openingDayDoneKey,
  openingDayCheckWorked,
  OPENING_DAY_LIST_TIMEOUT_MS,
} from '../../../src/scheduler/opening-day-repeat.js';
import { runOpeningDayDiscovery, type OpeningDayDeps, type OpeningDaySummary } from '../../../src/scheduler/opening-day-discovery.js';
import { fetchBSEBoard } from '../../../src/scrapers/bse-api-scraper.js';

const DAY = '2026-12-30';
const ist = (hhmm: string) => new Date(`${DAY}T${hhmm}:00+05:30`);
const store = (value: string | null = null) => ({ get: vi.fn().mockResolvedValue(value), set: vi.fn().mockResolvedValue('OK') });
const summary = (over: Partial<OpeningDaySummary> = {}): OpeningDaySummary => ({
  todayIso: DAY,
  nseRowsChecked: 3,
  bseRowsChecked: 2,
  written: [],
  skippedNonIpo: [],
  storedOpeningToday: [],
  failures: [],
  ...over,
});
const row = (outcome: OpeningDaySummary['written'][number]['outcome'], source: 'NSE' | 'BSE' = 'NSE') => ({ source, companyName: 'X Ltd', key: null, outcome });

describe('requirement 1.7: the opening-day check repeats until it works, never at or after 14:00', () => {
  it.each(['09:45', '09:52', '13:52', '13:59'])('runs at %s IST when the day is not done', async (at) => {
    expect(await openingDaySkipReason(store(), DAY, ist(at))).toBeNull();
  });

  it.each(['14:00', '14:07', '23:00'])('never runs at %s IST', async (at) => {
    expect(await openingDaySkipReason(store(), DAY, ist(at))).toBe('after-14:00');
  });

  it('stops for the day once marked done, and runs again the next day', async () => {
    const s = store();
    expect(await markOpeningDayDone(s, summary({ written: [row('inserted'), row('updated'), row('unchanged')] }))).toBe(true);
    expect(s.set.mock.calls[0][0]).toBe(openingDayDoneKey(DAY));
    expect(await openingDaySkipReason(store('x'), DAY, ist('09:52'))).toBe('already-done');
    expect(openingDayDoneKey('2026-12-31')).not.toBe(openingDayDoneKey(DAY));
  });

  it.each([
    ['one list fails', summary({ failures: ['NSE list: 503'] })],
    ['an IPO opening today fails to save', summary({ written: [row('failed')], failures: ['NSE X Ltd: boom'] })],
    ['a failed outcome alone', summary({ written: [row('inserted'), row('failed')] })],
  ])('keeps repeating when %s', async (_name, s1) => {
    const s = store();
    expect(await markOpeningDayDone(s, s1)).toBe(false);
    expect(s.set).not.toHaveBeenCalled();
  });

  it('a BSE-only or segment-less newcomer, a held or a skipped row does not keep it repeating', async () => {
    const written = [row('deferred', 'BSE'), row('deferred'), row('held'), row('skipped')];
    expect(await markOpeningDayDone(store(), summary({ written }))).toBe(true);
  });

  it('an unreadable or unwritable marker means one more run, never a lost one', async () => {
    const down = { get: vi.fn().mockRejectedValue(new Error('redis')), set: vi.fn().mockRejectedValue(new Error('redis')) };
    expect(await openingDaySkipReason(down, DAY, ist('10:07'))).toBeNull();
    expect(await markOpeningDayDone(down, summary())).toBe(false);
  });
});

describe('requirement 1.7: a list that was not read keeps the check repeating (PR 2430 review W1, W2)', () => {
  const run = async (over: Partial<OpeningDayDeps>) =>
    runOpeningDayDiscovery(
      { fetchNseList: async () => [], fetchBseList: fetchBSEBoard, storedOpeningOn: async () => [], writeRow: async () => 'unchanged', ...over },
      ist('13:52')
    );
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    ['an error object', { Message: 'An error has occurred.' }],
    ['null', null],
    ['a text', 'Access Denied'],
  ])('a BSE answer with no list (%s) is a failed read', async (_name, body) => {
    vi.useFakeTimers();
    vi.spyOn(global, 'fetch').mockImplementation(async () => ({ ok: true, status: 200, json: async () => body }) as any);
    const pending = run({});
    await vi.advanceTimersByTimeAsync(10_000);
    const result = await pending;
    expect(result.failures.join()).toContain('BSE list');
    expect(openingDayCheckWorked(result)).toBe(false);
  });

  it.each([[[]], [{ Table: [] }]])('an empty BSE list %j is a successful read', async (body) => {
    vi.spyOn(global, 'fetch').mockImplementation(async () => ({ ok: true, status: 200, json: async () => body }) as any);
    expect((await run({})).failures).toEqual([]);
  });

  it.each(['fetchNseList', 'fetchBseList'] as const)('a stalled %s ends the run well before 14:00 as a failed read', async (name) => {
    vi.useFakeTimers();
    let settled: OpeningDaySummary | undefined;
    void run({ fetchBseList: async () => [], [name]: () => new Promise<never>(() => {}) }).then((r) => (settled = r));
    await vi.advanceTimersByTimeAsync(OPENING_DAY_LIST_TIMEOUT_MS);
    expect(settled?.failures.join()).toContain(`no answer in ${OPENING_DAY_LIST_TIMEOUT_MS / 1000} s`);
  });
});
