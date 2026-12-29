/**
 * W1-09, requirement 1.9: a postponed or withdrawn issue shows within about 30 minutes, only on a status the exchange
 * states. Fixtures are BSE's real answers recorded 29 Dec 2026 (IPO_NO 7794, 7698 postponed; 7799 withdrawn; 8177
 * Utazzo, which carries no note although BSE notice 20261224-47 postponed it).
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import {
  checkExchangePullNotices,
  type PullNoticeCandidate,
  type PullNoticeDeps,
} from '../../../src/services/exchange-pull-notice.js';
import { asArray, mapBSEToScrapedIPO, type BSEDetailRow } from '../../../src/scrapers/bse-api-scraper.js';
import type { ScrapedIPO } from '../../../src/types/index.js';

vi.mock('../../../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const recorded = (n: number): BSEDetailRow =>
  asArray<BSEDetailRow>(
    JSON.parse(readFileSync(new URL(`../../fixtures/bse/bse-detail-${n}-recorded-2026-12-29.json`, import.meta.url), 'utf8')),
  )[0];

const candidate = (over: Partial<PullNoticeCandidate> = {}): PullNoticeCandidate => ({
  id: 'ipo-1',
  companyName: 'Dhanwel Hybrid Seeds Limited',
  symbol: 'DHANWEL',
  segment: 'SME',
  openDate: '2026-06-23',
  closeDate: '2026-06-25',
  bseIpoNo: 7794,
  ...over,
});

function deps(over: Partial<PullNoticeDeps> = {}) {
  const writeRow = vi.fn().mockResolvedValue('updated');
  return {
    writeRow,
    d: {
      readBseDetail: vi.fn(async (n: number) => recorded(n)),
      writeRow,
      bseBoardIpoNos: new Set<number>(),
      nseList: [] as ScrapedIPO[],
      ...over,
    } as PullNoticeDeps,
  };
}

describe('checkExchangePullNotices: BSE', () => {
  it.each([
    [7794, 'Dhanwel Hybrid Seeds Limited', 'POSTPONED'],
    [7698, 'Leapfrog Engineering Services Limited', 'POSTPONED'],
    [7799, 'Twinkle Papers Limited', 'WITHDRAWN'],
  ])('recorded answer %i writes the stated status and keeps the stored dates', async (n, companyName, status) => {
    const { d, writeRow } = deps();
    const out = await checkExchangePullNotices([candidate({ bseIpoNo: n, companyName })], d);
    expect(writeRow).toHaveBeenCalledTimes(1);
    const [source, payload] = writeRow.mock.calls[0];
    expect(source).toBe('BSE');
    expect(payload).toMatchObject({ companyName, status, openDate: '2026-06-23', closeDate: '2026-06-25', offeringType: 'IPO' });
    expect(payload.sourceKeys[0]).toMatchObject({ source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: String(n) });
    expect(payload.sourceKeys[0].attrs.postponed).toBe(status === 'POSTPONED');
    expect(out.written).toEqual([{ companyName, source: 'BSE', status, outcome: 'updated' }]);
  });

  it('an IPO missing from the BSE board with no note changes nothing and gives one report line', async () => {
    const { d, writeRow } = deps();
    const out = await checkExchangePullNotices(
      [candidate({ bseIpoNo: 8177, companyName: 'Utazzo Services Limited', symbol: 'UTAZZO' })],
      d,
    );
    expect(writeRow).not.toHaveBeenCalled();
    expect(out.report).toHaveLength(1);
    expect(out.report[0]).toContain('Utazzo Services Limited');
    expect(out.report[0]).toContain('BSE');
  });

  it('on the board with no note: nothing written, nothing reported', async () => {
    const { d, writeRow } = deps({ bseBoardIpoNos: new Set([8177]) });
    const out = await checkExchangePullNotices([candidate({ bseIpoNo: 8177, companyName: 'Utazzo Services Limited' })], d);
    expect(writeRow).not.toHaveBeenCalled();
    expect(out.report).toEqual([]);
  });

  it('a list that was not read is not an absence', async () => {
    const { d } = deps({ bseBoardIpoNos: null, nseList: null });
    const out = await checkExchangePullNotices([candidate({ bseIpoNo: 8177 }), candidate({ bseIpoNo: null })], d);
    expect(out.report).toEqual([]);
  });

  it('one failed read is reported and does not stop the next IPO', async () => {
    const { d, writeRow } = deps({
      readBseDetail: vi.fn(async (n: number) => {
        if (n === 1) throw new Error('BSE API HTTP 403', { cause: new Error('denied') });
        return recorded(n);
      }),
    });
    const out = await checkExchangePullNotices(
      [candidate({ bseIpoNo: 1, companyName: 'A Ltd' }), candidate({ bseIpoNo: 7794 })],
      d,
    );
    expect(out.failures).toEqual(['BSE A Ltd: BSE API HTTP 403 (denied)']);
    expect(writeRow).toHaveBeenCalledTimes(1);
  });
});

describe('checkExchangePullNotices: NSE (no saved NSE answer exists; wording from finding F-127)', () => {
  const nseRow = (over: Partial<ScrapedIPO>) =>
    ({ companyName: 'IC Electricals Company Limited', symbol: 'ICEL', status: 'OPEN', ...over }) as ScrapedIPO;
  const c = candidate({ bseIpoNo: null, symbol: 'ICEL', companyName: 'IC Electricals Company Limited' });

  it.each([
    [{ companyName: 'IC Electricals Company Limited-Issue postponed' }, 'POSTPONED'],
    [{ companyName: 'IC Electricals Company Limited - Issue Withdrawn' }, 'WITHDRAWN'],
    [{ status: 'POSTPONED' as const }, 'POSTPONED'],
  ])('%j -> %s', async (row, status) => {
    const { d, writeRow } = deps({ nseList: [nseRow(row)] });
    await checkExchangePullNotices([c], d);
    expect(writeRow.mock.calls[0]).toEqual([
      'NSE',
      expect.objectContaining({ companyName: 'IC Electricals Company Limited', status, symbol: 'ICEL' }),
    ]);
  });

  it('a plain row writes nothing; a missing row writes nothing and is reported', async () => {
    const plain = deps({ nseList: [nseRow({})] });
    expect((await checkExchangePullNotices([c], plain.d)).report).toEqual([]);
    const gone = deps({ nseList: [] });
    expect((await checkExchangePullNotices([c], gone.d)).report).toHaveLength(1);
    expect(plain.writeRow).not.toHaveBeenCalled();
    expect(gone.writeRow).not.toHaveBeenCalled();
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
