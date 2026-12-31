/**
 * W1-09, requirement 1.9: a postponed or withdrawn issue shows within about 30 minutes, only on a status the exchange
 * states. Fixtures are BSE's real answers recorded 29 Dec 2026 (IPO_NO 7794, 7698 postponed; 7799 withdrawn; 8177
 * Utazzo, which carries no note although BSE notice 20261224-47 postponed it).
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { checkPullNotice, type PullNoticeDeps } from '../../../src/services/exchange-pull-notice.js';
import type { LiveIpoTarget } from '../../../src/scheduler/live-dates-status.js';
import type { OpeningDayPayload } from '../../../src/scheduler/opening-day-discovery.js';
import { asArray, mapBSEToScrapedIPO, type BSEDetailRow } from '../../../src/scrapers/bse-api-scraper.js';
import type { ScrapedIPO } from '../../../src/types/index.js';
import { logger } from '../../../src/utils/logger.js';

vi.mock('../../../src/utils/logger.js', () => {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { default: log, logger: log };
});

const recorded = (n: number): BSEDetailRow =>
  asArray<BSEDetailRow>(
    JSON.parse(readFileSync(new URL(`../../fixtures/bse/bse-detail-${n}-recorded-2026-12-29.json`, import.meta.url), 'utf8')),
  )[0];

const target = (over: Partial<LiveIpoTarget> = {}): LiveIpoTarget => ({
  id: 'ipo-1',
  companyName: 'Dhanwel Hybrid Seeds Limited',
  status: 'OPEN',
  openDate: '2026-06-23',
  closeDate: '2026-06-25',
  segment: 'SME',
  listingExchanges: ['BSE'],
  designatedExchange: null,
  ...over,
});

function deps(bseIpoNo: number | null, over: Partial<PullNoticeDeps> = {}) {
  const writeStatus = vi.fn().mockResolvedValue('updated');
  return {
    writeStatus,
    d: {
      storedKeys: async () => ({ bseIpoNo, symbol: 'SYM' }),
      readBseDetail: vi.fn(async (n: number) => recorded(n)),
      writeStatus,
      ...over,
    } as PullNoticeDeps,
  };
}

const nsePayload = (over: Partial<OpeningDayPayload> = {}): OpeningDayPayload => ({
  companyName: 'IC Electricals Company Limited',
  status: 'OPEN',
  openDate: '2026-06-25',
  closeDate: '2026-06-30',
  symbol: 'ICEL',
  segment: 'SME',
  listingExchange: 'NSE',
  offeringType: 'IPO',
  sourceKeys: [],
  ...over,
});

describe('checkPullNotice: a refused band is recorded (requirement 4.3)', () => {
  it.each(['SME', 'MAINBOARD'] as const)('logs the refusal on the %s record and still writes the status', async (segment) => {
    const detail = { ...recorded(7794), Price_Band: '120.00-100.00' };
    const recordRefused = vi.fn(async () => {});
    const { d, writeStatus } = deps(7794, { readBseDetail: async () => detail, recordRefusedBand: recordRefused });
    await checkPullNotice(target({ segment }), { rows: {} }, d);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ job: 'pull-notice', priceBand: '120.00-100.00', reason: expect.stringContaining('BAND_MAX_BELOW_MIN') }),
      'BSE price band refused, not saved',
    );
    expect(writeStatus.mock.calls[0][1].sourceKeys[0].attrs).toMatchObject({ priceMin: null, priceMax: null });
    expect(recordRefused.mock.calls).toEqual([['ipo-1', { printed: '120.00-100.00', reason: 'BAND_MAX_BELOW_MIN: band max 100 is below min 120' }]]);
  });
});

describe('checkPullNotice: BSE', () => {
  it.each([
    [7794, 'Dhanwel Hybrid Seeds Limited', 'POSTPONED', '2026-06-23'],
    [7698, 'Leapfrog Engineering Services Limited', 'POSTPONED', '2026-04-22'],
    [7799, 'Twinkle Papers Limited', 'WITHDRAWN', '2026-06-29'],
  ])('recorded answer %i writes the stated status and keeps the stored dates', async (n, companyName, status, openDate) => {
    const { d, writeStatus } = deps(n);
    const out = await checkPullNotice(target({ companyName, openDate, closeDate: '2026-07-02' }), { rows: {} }, d);
    expect(out).toEqual({ source: 'BSE', status, outcome: 'updated' });
    const [source, payload, ipoId] = writeStatus.mock.calls[0];
    expect([source, ipoId]).toEqual(['BSE', 'ipo-1']);
    expect(payload).toMatchObject({ companyName, status, openDate, closeDate: '2026-07-02', offeringType: 'IPO' });
    expect(payload.sourceKeys[0]).toMatchObject({ source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: String(n) });
    expect(payload.sourceKeys[0].attrs.postponed).toBe(status === 'POSTPONED');
  });

  it('a record with no note (Utazzo, 8177) writes nothing, on the board or off it', async () => {
    const { d, writeStatus } = deps(8177);
    expect(await checkPullNotice(target({ companyName: 'Utazzo Services Limited' }), { rows: {} }, d)).toBeNull();
    expect(writeStatus).not.toHaveBeenCalled();
  });

  it('a row with no stored number reads the record the board names', async () => {
    const { d, writeStatus } = deps(null);
    const bse = nsePayload({ listingExchange: 'BSE', sourceKeys: [{ source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: '7799' }] as never });
    await checkPullNotice(target({ companyName: 'Twinkle Papers Limited' }), { rows: { BSE: bse } }, d);
    expect(writeStatus.mock.calls[0][1].status).toBe('WITHDRAWN');
  });

  it("an earlier attempt's record does not pull the relaunched issue (Dhanwel 7794 after its relaunch)", async () => {
    const { d, writeStatus } = deps(7794);
    expect(await checkPullNotice(target({ openDate: '2026-08-19', closeDate: '2026-08-21' }), { rows: {} }, d)).toBeNull();
    expect(writeStatus).not.toHaveBeenCalled();
  });

  it("the board's record is read before an older stored number", async () => {
    const { d, writeStatus } = deps(7794);
    const bse = nsePayload({ listingExchange: 'BSE', sourceKeys: [{ source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: '8177' }] as never });
    await checkPullNotice(target(), { rows: { BSE: bse } }, d);
    expect(d.readBseDetail).toHaveBeenCalledWith(8177);
    expect(writeStatus).not.toHaveBeenCalled();
  });

  it('a failed read is thrown with its cause, so the job reports it', async () => {
    const { d } = deps(1, {
      readBseDetail: async () => {
        throw new Error('BSE API HTTP 403', { cause: new Error('denied') });
      },
    });
    await expect(checkPullNotice(target(), { rows: {} }, d)).rejects.toThrow('BSE record 1 not read: BSE API HTTP 403 (denied)');
  });
});

describe('checkPullNotice: NSE (no saved NSE answer exists; wording from finding F-127)', () => {
  const t = target({ companyName: 'IC Electricals Company Limited', listingExchanges: ['NSE'] });

  it.each([
    [{ companyName: 'IC Electricals Company Limited-Issue postponed' }, 'POSTPONED'],
    [{ companyName: 'IC Electricals Company Limited - Issue Withdrawn' }, 'WITHDRAWN'],
    [{ status: 'POSTPONED' as const }, 'POSTPONED'],
  ])('%j -> %s, under the stored name and dates', async (row, status) => {
    const { d, writeStatus } = deps(null);
    await checkPullNotice(t, { rows: { NSE: nsePayload(row) } }, d);
    expect(writeStatus.mock.calls[0]).toEqual([
      'NSE',
      expect.objectContaining({ companyName: 'IC Electricals Company Limited', status, openDate: '2026-06-23', closeDate: '2026-06-25' }),
      'ipo-1',
    ]);
  });

  it('a plain row and a missing row write nothing', async () => {
    const { d, writeStatus } = deps(null);
    expect(await checkPullNotice(t, { rows: { NSE: nsePayload() } }, d)).toBeNull();
    expect(await checkPullNotice(t, { rows: {} }, d)).toBeNull();
    expect(writeStatus).not.toHaveBeenCalled();
  });
});

describe('the full BSE scrape reads the same recorded answers', () => {
  it.each([
    [7794, 'POSTPONED'],
    [7698, 'POSTPONED'],
    [7799, 'WITHDRAWN'],
  ])('IPO_NO %i -> %s', (n, status) => {
    const detail = recorded(n);
    const ipo = mapBSEToScrapedIPO({ Scrip_name: detail.ScripName, Start_Dt: '2026-06-23T00:00:00', End_Dt: '2026-06-25T00:00:00' } as never, detail);
    // 7794: BSE spells its own record "Hybird" and its note "Hybrid".
    expect(ipo.status).toBe(status);
  });
});

// Tester fault 1 (29 Dec): a BSE write that changes nothing must not end the check, and a notice never fails silently.
describe('checkPullNotice: a stated notice that the BSE write did not store', () => {
  const nseSays = nsePayload({ companyName: 'Dhanwel Hybrid Seeds Limited-Issue postponed' });

  it('tries the NSE notice', async () => {
    const writeStatus = vi.fn().mockResolvedValueOnce('unchanged').mockResolvedValueOnce('updated');
    const alertUnwritten = vi.fn();
    const { d } = deps(7794, { writeStatus, alertUnwritten });
    const out = await checkPullNotice(target(), { rows: { NSE: nseSays } }, d);
    expect(out).toEqual({ source: 'NSE', status: 'POSTPONED', outcome: 'updated' });
    expect(writeStatus).toHaveBeenCalledTimes(2);
    expect(alertUnwritten).not.toHaveBeenCalled();
  });

  it.each(['unchanged', 'skipped'])('alerts once when no write stores it (%s), NSE silent', async (outcome) => {
    const alertUnwritten = vi.fn();
    const { d } = deps(7794, { writeStatus: vi.fn().mockResolvedValue(outcome), alertUnwritten });
    await checkPullNotice(target(), { rows: {} }, d);
    expect(alertUnwritten).toHaveBeenCalledTimes(1);
    expect(alertUnwritten).toHaveBeenCalledWith({
      ipoId: 'ipo-1', companyName: 'Dhanwel Hybrid Seeds Limited', source: 'BSE', status: 'POSTPONED', outcome,
    });
  });

  it('alerts once when neither write stores it', async () => {
    const alertUnwritten = vi.fn();
    const { d } = deps(7794, { writeStatus: vi.fn().mockResolvedValue('unchanged'), alertUnwritten });
    await checkPullNotice(target(), { rows: { NSE: nseSays } }, d);
    expect(alertUnwritten).toHaveBeenCalledTimes(1);
  });

  it('still reports a failed BSE read when the NSE notice is not stored either', async () => {
    const alertUnwritten = vi.fn();
    const { d } = deps(7794, {
      readBseDetail: vi.fn().mockRejectedValue(new Error('HTTP 500')),
      writeStatus: vi.fn().mockResolvedValue('unchanged'),
      alertUnwritten,
    });
    await expect(checkPullNotice(target(), { rows: { NSE: nseSays } }, d)).rejects.toThrow(/7794 not read: HTTP 500/);
    expect(alertUnwritten).toHaveBeenCalledTimes(1);
  });
});

describe('checkPullNotice: a notice it does not understand (requirement 1.9 safety net)', () => {
  const unread = () => {
    const send = vi.fn().mockResolvedValue({ sent: true });
    return { send, notice: { env: 'staging', isClaimed: async () => false, claim: async () => {}, send } };
  };
  // Constructed wording: the recorded record 8177 with a note BSE never served.
  const withNote = (note: string) => async () => ({ ...recorded(8177), Notes: note });
  const open = target({ companyName: 'Utazzo Services Limited', openDate: '2026-06-23' });

  it('alerts and writes no status', async () => {
    const { send, notice } = unread();
    const { d, writeStatus } = deps(8177, { readBseDetail: withNote('The issue has been cancelled'), unreadNotice: notice });
    expect(await checkPullNotice(open, { rows: {} }, d)).toBeNull();
    expect(writeStatus).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('alerts on an NSE name suffix it does not understand', async () => {
    const { send, notice } = unread();
    const { d, writeStatus } = deps(null, { unreadNotice: notice });
    await checkPullNotice(open, { rows: { NSE: nsePayload({ companyName: 'IC Electricals Company Limited-Issue cancelled' }) } }, d);
    expect(writeStatus).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('is silent on the recorded record with no note, on a closed IPO and on an earlier attempt', async () => {
    const { send, notice } = unread();
    await checkPullNotice(open, { rows: {} }, deps(8177, { unreadNotice: notice }).d);
    const cancelled = { readBseDetail: withNote('The issue has been cancelled'), unreadNotice: notice };
    await checkPullNotice({ ...open, status: 'CLOSED' }, { rows: {} }, deps(8177, cancelled).d);
    await checkPullNotice({ ...open, openDate: '2027-08-19', closeDate: '2027-08-21' }, { rows: {} }, deps(8177, cancelled).d);
    expect(send).not.toHaveBeenCalled();
  });
});
