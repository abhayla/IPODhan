/**
 * Row E-final-sub-kept-when-category-missing (requirement 1.28): the three ways a subscription could still
 * read, or stay, final wrongly. Mainboard, NSE SME and BSE SME.
 */
import { parseNSESubscriptionTableRows, transformActiveCategorySubscription, transformCurrentIssueSubscription, transformSmeBidDetails } from '../../src/scrapers/nse-subscription-parser.js';
import { mapBSESubscription } from '../../src/scrapers/bse-api-scraper.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runFinalSubscriptionPass, type FinalPassCandidate, type FinalPassDeps, type StoredReading } from '../../src/scheduler/final-subscription-pass.js';
import { createSubscriptionSnapshot } from '../../src/services/data-persister.js';
import { earlyTableDiffers } from '../../src/services/final-subscription-marks.js';
import { validateSubscriptionData, type ScrapedSubscription } from '../../src/utils/validators.js';

const repo = { latest: null as unknown, marker: null as unknown, written: vi.fn() };
vi.mock('@ipodhan/shared/repositories', async (original) => ({
  ...(await original<object>()),
  SubscriptionRepository: class {
    findLatest = async () => repo.latest;
  },
  FieldSourcesRepository: class {
    findByField = async () => repo.marker;
    trackFieldUpdate = async (input: unknown) => repo.written(input);
  },
}));

const SEGMENTS = [
  ['mainboard', 'MAINBOARD', {}],
  ['NSE SME', 'SME', { unproven: true }],
  ['BSE SME', 'SME', { symbol: '', bseIpoNo: 8156, unproven: true }],
] as const;

describe.each(SEGMENTS)('a higher total that lacks a category of the final figure (%s)', (_name, _segment, extra) => {
  const candidate: FinalPassCandidate = { id: 'ipo-1', companyName: 'Way Two Ltd', symbol: 'WAY2', closeDate: '2026-12-30', ...extra };
  const stored: StoredReading = {
    id: 'snap-0', total: 5.89, at: '2026-12-30T13:30:00.000Z', hasShares: false, confirmed: true,
    counts: { qibSubscription: '6.00', niiSubscription: '6.20', retailSubscription: '5.50' } as StoredReading['counts'],
  };
  const answer = (total: number): ScrapedSubscription => ({ ipoCompanyName: 'Way Two Ltd', totalSubscription: total, qibSubscription: 6, retailSubscription: 5.5, timestamp: '2026-12-30T13:30:00.000Z', exchangeTimed: true });
  const nextDay = new Date('2026-12-31T00:05:00+05:30');

  const deps = (total: number) => {
    const d = {
      loadCandidates: vi.fn().mockResolvedValue([candidate]),
      isDone: vi.fn().mockResolvedValue(false),
      claimAttempt: vi.fn().mockResolvedValue(1),
      markDone: vi.fn(),
      fetchFinal: vi.fn().mockResolvedValue(answer(total)),
      latest: vi.fn().mockResolvedValue(stored),
      confirm: vi.fn(),
      persist: vi.fn().mockResolvedValue('snap-1'),
      heldCorrection: vi.fn().mockResolvedValue(null),
      holdCorrection: vi.fn(),
      noteExchangeAnswer: vi.fn(),
      isProtected: vi.fn().mockResolvedValue(false),
    } satisfies FinalPassDeps;
    return d;
  };

  it('writes the higher total at once and does not call it final', async () => {
    const d = deps(5.92);
    const r = await runFinalSubscriptionPass(d, nextDay);
    expect(r.items[0].outcome).toBe('WRITTEN');
    expect(d.persist).toHaveBeenCalledWith('ipo-1', expect.objectContaining({ totalSubscription: 5.92 }));
    expect(d.confirm).not.toHaveBeenCalled();
  });

  it('still keeps the figure for a lower total that lacks a category, and notes what the exchange said', async () => {
    const d = deps(5.85);
    const r = await runFinalSubscriptionPass(d, nextDay);
    expect(r.items[0].outcome).toBe('SUPPRESSED');
    expect(d.persist).not.toHaveBeenCalled();
    expect(d.noteExchangeAnswer).toHaveBeenCalledWith('ipo-1', 'snap-0', { total: 5.85, at: nextDay.toISOString() });
  });
});

describe.each(SEGMENTS)('a Chittorgarh table timed before 19:00 on the closing day (%s)', (_name, segment) => {
  beforeEach(() => {
    repo.written.mockClear();
    repo.latest = { id: 'snap-0', totalSubscription: '1038.19', sharesOffered: null, totalSharesBid: null, timestamp: new Date('2026-12-22T19:00:00+05:30') };
    repo.marker = null;
  });
  const confirm = async (total: number, asOn: string) => {
    const { makeChittorgarhOfferFillDeps } = await import('../../src/services/chittorgarh-offer-fill.js');
    const db = { execute: async () => ({ rows: [{ segment }] }) };
    const d = makeChittorgarhOfferFillDeps({ db: db as never, redis: {} as never, fetchHtml: async () => '', logger: console as never });
    return d.confirmSubscription!(
      { ipoId: 'ipo-1', closeDate: '2026-12-22', verifierUrl: 'https://www.chittorgarh.com/ipo/x/1/' } as never,
      { ipoCompanyName: 'X', totalSubscription: total, timestamp: asOn },
      { marketMakerShares: null } as never,
      new Date('2026-12-23T00:03:00+05:30')
    );
  };

  it('does not confirm a total that only falls inside the tolerance', async () => {
    expect(await confirm(1037.59, '2026-12-22T17:55:00+05:30')).toBe(false);
    expect(repo.written).not.toHaveBeenCalled();
  });
  it('confirms the same total at two decimals', async () => {
    expect(await confirm(1038.19, '2026-12-22T17:55:00+05:30')).toBe(true);
  });
  it('keeps the usual tolerance for the final table', async () => {
    expect(await confirm(1037.59, '2026-12-22T19:00:00+05:30')).toBe(true);
  });
});

describe('earlyTableDiffers', () => {
  it('judges the next day as final', () => expect(earlyTableDiffers('2026-12-22', '2026-12-23T00:02:00+05:30', 5, 5.01)).toBe(false));
});

describe.each(SEGMENTS)('a reading the exchange sent without a time, saved by any writer (%s)', (_name, _segment, extra) => {
  const source = 'bseIpoNo' in extra ? 'BSE' : 'NSE';
  const reading = { ipoCompanyName: 'Full Cycle Untimed', totalSubscription: 9.44, timestamp: new Date().toISOString() };

  const save = async (over: Partial<ScrapedSubscription> = {}) => {
    const trackFieldUpdate = vi.fn(async (_input: Record<string, unknown>) => ({}));
    const repository = { findIssueContext: async () => null, findLatest: async () => null, findShown: async () => null, hasExchangeReading: async () => false, createSnapshot: async () => ({ id: 'snap-1' }) };
    const validated = validateSubscriptionData({ ...reading, ...over });
    await createSubscriptionSnapshot(repository as never, 'ipo-1', validated.data!, { source, fieldSources: { trackFieldUpdate, findByField: async () => null } as never });
    return trackFieldUpdate;
  };

  it('is marked untimed, so no second site can confirm it', async () => {
    expect(await save()).toHaveBeenCalledWith(expect.objectContaining({ source, dataLineage: expect.objectContaining({ snapshotId: 'snap-1', untimed: true }) }));
  });
  it('keeps that mark beside the computed-total mark', async () => {
    expect(await save({ computedFromBids: true, sharesOffered: 100, totalSharesBid: 944 })).toHaveBeenLastCalledWith(
      expect.objectContaining({ dataLineage: expect.objectContaining({ computedFromBids: true, untimed: true }) })
    );
  });
  it('marks nothing on a reading that carries the exchange time', async () => {
    expect(await save({ exchangeTimed: true })).not.toHaveBeenCalled();
  });
});

describe('every subscription reader, at the save point', () => {
  const marks = async (reading: ScrapedSubscription | null, source: string) => {
    const trackFieldUpdate = vi.fn(async (_input: Record<string, unknown>) => ({}));
    const repository = { findIssueContext: async () => null, findLatest: async () => null, findShown: async () => null, hasExchangeReading: async () => false, createSnapshot: async () => ({ id: 'snap-1' }) };
    await createSubscriptionSnapshot(repository as never, 'ipo-1', validateSubscriptionData(reading!).data!, { source, fieldSources: { trackFieldUpdate, findByField: async () => null } as never });
    return trackFieldUpdate;
  };
  const untimed = expect.objectContaining({ dataLineage: expect.objectContaining({ untimed: true }) });
  const nseRows = [
    { srNo: '1', category: 'Qualified Institutional Buyers(QIBs)', noOfShareOffered: '100', noOfSharesBid: '900', noOfTotalMeant: '9.00' },
    { srNo: null, category: 'Total', noOfShareOffered: '100', noOfSharesBid: '944', noOfTotalMeant: '9.44' },
  ];
  const smeDetail = (activeCat: object) => ({
    bidDetails: [{ srNo: '1', noOfshareBid: '944' }, { srNo: null, noOfshareBid: '944' }],
    demandGraph: { totalIssueSize: '100', noOfTimesIssueSubscribed: '9.44' },
    activeCat,
  });
  const bseRows = (Maxdt?: string) => [{ SRNo: null, col2: 'Total', col3: '100', col4: '944', col5: '9.44', Maxdt }] as never;

  it('NSE current-issue row (no time printed): untimed', async () => {
    const row = { companyName: 'Full Cycle Untimed', symbol: 'X', series: 'SME', noOfTime: '9.44' };
    expect(await marks(transformCurrentIssueSubscription(row), 'NSE')).toHaveBeenCalledWith(untimed);
  });
  it('NSE browser table rows (no time read): untimed', async () => {
    expect(await marks(parseNSESubscriptionTableRows([{ category: 'Total', value: '9.44' }], 'X', 'X Limited'), 'NSE')).toHaveBeenCalledWith(untimed);
  });
  it.each([
    ['NSE category table', () => transformActiveCategorySubscription({ dataList: nseRows, updateTime: 'Updated as on 22-Dec-2026 19:00:00' }, 'X', 'X Limited'), 'NSE'],
    ['NSE SME bid details', () => transformSmeBidDetails(smeDetail({ updateTime: 'Updated as on 22-Dec-2026 19:00:00' }), 'X', 'X Limited'), 'NSE'],
    ['BSE demand table', () => mapBSESubscription(bseRows('12/22/2026 7:00:00 PM'), 'X Limited'), 'BSE'],
  ] as const)('%s with the printed time stays timed', async (_name, read, source) => {
    expect(read()!.exchangeTimed).toBe(true);
    expect(await marks(read(), source)).not.toHaveBeenCalled();
  });
  it.each([
    ['NSE category table', () => transformActiveCategorySubscription({ dataList: nseRows }, 'X', 'X Limited'), 'NSE'],
    ['NSE SME bid details', () => transformSmeBidDetails(smeDetail({}), 'X', 'X Limited'), 'NSE'],
    ['BSE demand table', () => mapBSESubscription(bseRows(), 'X Limited'), 'BSE'],
  ] as const)('%s without a printed time is untimed', async (_name, read, source) => {
    expect(await marks(read(), source)).toHaveBeenCalledWith(untimed);
  });
  it('a Chittorgarh reading is not an exchange reading and keeps its own mark', async () => {
    const reading = { ipoCompanyName: 'X', totalSubscription: 9.44, timestamp: new Date().toISOString() };
    expect(await marks(reading, 'CHITTORGARH')).not.toHaveBeenCalled();
  });
});
