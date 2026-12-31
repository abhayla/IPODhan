import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  runFinalSubscriptionPass,
  finalPassDoneKey,
  FINAL_SUBSCRIPTION_READER_VERSION,
  type FinalPassDeps,
  type FinalPassCandidate,
  type StoredReading,
} from '../../src/scheduler/final-subscription-pass.js';
import { hasMissingCategoryCounts, readingGainsCounts } from '../../src/services/subscription-count-gaps.js';
import { isSmeActiveCategory, transformSmeBidDetails } from '../../src/scrapers/nse-subscription-parser.js';
import { planSmeCategoryFill } from '../../src/services/chittorgarh-sme-category-fill.js';
import type { ScrapedSubscription } from '../../src/utils/validators.js';

const fixture = (name: string) => JSON.parse(readFileSync(join(__dirname, '../fixtures/nse', name), 'utf8'));

// Real stored shape (prod, 26 Dec 2026): times per category from before the count columns, totals with counts.
const OLD_ROW = {
  qibSubscription: '3.00', niiSubscription: '2.00', retailSubscription: '1.00',
  qibSharesOffered: null, qibSharesBid: null, sharesOffered: 100, totalSharesBid: 200,
};
const FULL: ScrapedSubscription = {
  ipoCompanyName: 'Ujin Pharma', totalSubscription: 2, sharesOffered: 100, totalSharesBid: 200,
  qibSubscription: 3, qibSharesOffered: 10, qibSharesBid: 30,
  niiSubscription: 2, niiSharesOffered: 10, niiSharesBid: 20,
  retailSubscription: 1, retailSharesOffered: 10, retailSharesBid: 10,
  coverage: 'CONSOLIDATED', timestamp: '2026-12-21T13:35:00.000Z', exchangeTimed: true,
};

describe('category share counts', () => {
  it('a category with a multiple and no counts is a gap', () => {
    expect(hasMissingCategoryCounts(OLD_ROW)).toBe(true);
    expect(hasMissingCategoryCounts(FULL)).toBe(false);
    expect(hasMissingCategoryCounts({ sharesOffered: 100, totalSharesBid: 200 })).toBe(false);
  });
  it('an answer that adds counts is a gain; one that drops a stored category multiple is not', () => {
    expect(readingGainsCounts(FULL, OLD_ROW)).toBe(true);
    expect(readingGainsCounts(FULL, FULL)).toBe(false);
    const bidsOnly: ScrapedSubscription = { ipoCompanyName: 'x', totalSubscription: 2, qibSharesBid: 30, timestamp: FULL.timestamp, exchangeTimed: true };
    expect(readingGainsCounts(bidsOnly, OLD_ROW)).toBe(false);
    // A stored 0.00 is not a figure to protect.
    expect(readingGainsCounts(bidsOnly, { ...OLD_ROW, qibSubscription: '0.00', niiSubscription: '0.00', retailSubscription: '0.00' })).toBe(true);
  });
  it('a bNII or sNII multiple the write rules now blank does not stop the counts (BSE SME)', () => {
    const answer: ScrapedSubscription = { ipoCompanyName: 'x', totalSubscription: 2, qibSubscription: 3, qibSharesBid: 30, niiSharesBid: 20, niiSubscription: 2, retailSubscription: 1, retailSharesBid: 10, timestamp: FULL.timestamp, exchangeTimed: true };
    expect(readingGainsCounts(answer, { ...OLD_ROW, bNIISubscription: '2.00', sNIISubscription: '1.00' })).toBe(true);
  });
});

const UJIN: FinalPassCandidate = { id: 'ipo-ujin', companyName: 'Ujin Pharma', symbol: 'UJINPHARMA', closeDate: '2026-12-21' };
const fiveDaysLater = new Date('2026-12-26T05:00:00Z');
const storedOld = (over: Partial<StoredReading> = {}): StoredReading => ({
  id: 'snap-0', total: 2, at: '2026-12-21T13:35:00.000Z', hasShares: false, confirmed: true, counts: OLD_ROW, ...over,
});

function deps(over: Partial<FinalPassDeps> = {}) {
  const d: FinalPassDeps = {
    heldCorrection: vi.fn().mockResolvedValue(null),
    holdCorrection: vi.fn().mockResolvedValue(undefined),
    loadCandidates: vi.fn().mockResolvedValue([UJIN]),
    isDone: vi.fn().mockResolvedValue(false),
    claimAttempt: vi.fn().mockResolvedValue(1),
    markDone: vi.fn().mockResolvedValue(undefined),
    fetchFinal: vi.fn().mockResolvedValue(FULL),
    latest: vi.fn().mockResolvedValue(storedOld()),
    confirm: vi.fn().mockResolvedValue(undefined),
    persist: vi.fn().mockResolvedValue('snap-1'),
    isProtected: vi.fn().mockResolvedValue(false),
    ...over,
  };
  return d;
}

describe('final pass with an equal total and missing category counts', () => {
  it('writes the reading that carries the counts and keeps an already final figure final', async () => {
    const d = deps();
    const r = await runFinalSubscriptionPass(d, fiveDaysLater);
    expect(d.persist).toHaveBeenCalledWith('ipo-ujin', FULL);
    expect(d.confirm).toHaveBeenCalledWith(UJIN, 'snap-1');
    expect(r.items[0].outcome).toBe('WRITTEN');
  });
  it('does not rewrite when the answer adds nothing', async () => {
    const bare: ScrapedSubscription = { ipoCompanyName: 'x', totalSubscription: 2, coverage: 'CONSOLIDATED', timestamp: FULL.timestamp, exchangeTimed: true };
    const d = deps({ fetchFinal: vi.fn().mockResolvedValue(bare) });
    const r = await runFinalSubscriptionPass(d, fiveDaysLater);
    expect(d.persist).not.toHaveBeenCalled();
    expect(r.items[0].outcome).toBe('ALREADY_FINAL');
  });
  it('compares what would be stored, not the raw answer', async () => {
    const d = deps({ asStored: vi.fn().mockResolvedValue({ ...FULL, qibSharesOffered: undefined, qibSharesBid: undefined, niiSharesOffered: undefined, niiSharesBid: undefined, retailSharesOffered: undefined, retailSharesBid: undefined }) });
    await runFinalSubscriptionPass(d, fiveDaysLater);
    expect(d.persist).not.toHaveBeenCalled();
  });
  it('a shares mark left by the older reader does not stop the new one', () => {
    expect(finalPassDoneKey('a', 'shares')).toContain(`reader${FINAL_SUBSCRIPTION_READER_VERSION}`);
    expect(FINAL_SUBSCRIPTION_READER_VERSION).toBeGreaterThanOrEqual(3);
  });
});

describe('NSE SME category bids (ipo-detail bidDetails)', () => {
  const green = fixture('ipo-detail-GREENASIA.live-2026-10-03.json');
  const eventions = fixture('ipo-detail-EVENTIONS.live-2026-10-03.json');

  it('knows the SME category table, which states zero shares offered everywhere', () => {
    expect(isSmeActiveCategory(green.activeCat)).toBe(true);
    expect(isSmeActiveCategory(fixture('ipo-active-category-AUGMONT.live-2026-08-22.json'))).toBe(false);
  });
  it('reads every category bid, individuals included, and the exchange totals', () => {
    const r = transformSmeBidDetails(green, 'GREENASIA', 'Green Asia Impex')!;
    expect(r).toMatchObject({
      qibSharesBid: 3907200, sNiiSharesBid: 347200, retailSharesBid: 1241600,
      totalSharesBid: 6923200, sharesOffered: 7057600, totalSubscription: 0.98, coverage: 'EXCHANGE_ONLY',
      timestamp: '2026-10-01T13:30:00.000Z',
    });
    // NSE publishes no shares offered per category for an SME, so no multiple is claimed.
    for (const k of ['qibSubscription', 'niiSubscription', 'retailSubscription', 'qibSharesOffered', 'retailSharesOffered'] as const) expect(r[k]).toBeUndefined();
  });
  // NSE's NII rows hold the market maker's own bid, which is not a public bid (OD-277).
  it('takes the market maker out of NII where its application is visible (Eventions, 1,62,000)', () => {
    const r = transformSmeBidDetails(eventions, 'EVENTIONS', 'Eventions')!;
    expect(r).toMatchObject({ niiSharesBid: 63600, bNiiSharesBid: 19200, sNiiSharesBid: 44400, totalSharesBid: 5664000 });
  });
  it('leaves NII and bNII blank where the market maker cannot be told apart (Green Asia states 3,55,200, bids show 3,36,000)', () => {
    const r = transformSmeBidDetails(green, 'GREENASIA', 'Green Asia Impex')!;
    expect(r.niiSharesBid).toBeUndefined();
    expect(r.bNiiSharesBid).toBeUndefined();
  });
  it('leaves NII blank below the reserved portion too: the maker can bid less than it (one corporate, 3,36,000)', () => {
    const early = {
      ...green,
      bidDetails: [
        { srNo: '2', noOfshareBid: '336000', noofapplication: '1' },
        { srNo: '2.1', noOfshareBid: '336000', noofapplication: '1' },
        { srNo: '2.1(a)', noOfshareBid: '336000', noofapplication: '1' },
        { srNo: null, noOfshareBid: '336000' },
      ],
    };
    const r = transformSmeBidDetails(early, 'GREENASIA', 'x')!;
    expect(r.niiSharesBid).toBeUndefined();
    expect(r.bNiiSharesBid).toBeUndefined();
  });
  it('keeps a NII of zero, which holds no market maker bid', () => {
    const none = {
      ...green,
      bidDetails: [{ srNo: '2', noOfshareBid: '0' }, { srNo: '3', noOfshareBid: '2000' }, { srNo: null, noOfshareBid: '2000' }],
    };
    expect(transformSmeBidDetails(none, 'GREENASIA', 'x')).toMatchObject({ niiSharesBid: 0, retailSharesBid: 2000 });
  });
  it('leaves the after-close fill free to complete NII and bNII', () => {
    const stored = transformSmeBidDetails(eventions, 'EVENTIONS', 'Eventions')!;
    const page = {
      ...stored, totalSubscription: 1.79, timestamp: '2026-10-01T13:00:00.000Z',
      niiSubscription: 0.5, niiSharesOffered: 127200, bNIISubscription: 0.23, bNiiSharesOffered: 84800,
    };
    const blank = { qibSubscription: null, niiSubscription: null, retailSubscription: null, employeeSubscription: null, bNIISubscription: null, sNIISubscription: null };
    const plan = planSmeCategoryFill({
      closeDate: '2026-10-01', today: '2026-10-03', page, marketMakerShares: 162000,
      stored: { ...blank, ...stored, ...blank, totalSubscription: stored.totalSubscription, sharesOffered: stored.sharesOffered!, totalSharesBid: stored.totalSharesBid! },
    });
    expect(plan).toMatchObject({ categories: expect.arrayContaining(['niiSubscription', 'bNIISubscription']) });
  });
  it('the second real payload adds up too', () => {
    const r = transformSmeBidDetails(eventions, 'EVENTIONS', 'Eventions')!;
    expect(r).toMatchObject({ retailSharesBid: 1197600, totalSharesBid: 5664000, sharesOffered: 3230400, totalSubscription: 1.75 });
  });
  it('refuses a table whose categories do not add up to its total', () => {
    const broken = { ...green, bidDetails: green.bidDetails.filter((x: { srNo: string }) => x.srNo !== '3') };
    expect(transformSmeBidDetails(broken, 'GREENASIA', 'x')).toBeNull();
  });
});

describe('the NSE client on an SME symbol', () => {
  it('returns the category bids from ipo-detail when the category table states zero offered', async () => {
    const green = fixture('ipo-detail-GREENASIA.live-2026-10-03.json');
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      const url = String(input);
      asked.push(url);
      const body = url.includes('/api/ipo-active-category') ? green.activeCat : url.includes('/api/ipo-detail') ? green : {};
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', 'set-cookie': 'a=b' } });
    }));
    const { fetchConsolidatedSubscription } = await import('../../src/scrapers/nse-api-client.js');
    const r = await fetchConsolidatedSubscription('GREENASIA', 'Green Asia Impex');
    vi.unstubAllGlobals();
    expect(r).toMatchObject({ retailSharesBid: 1241600, totalSharesBid: 6923200, coverage: 'EXCHANGE_ONLY' });
    expect(asked.some((u) => u.includes('ipo-detail?symbol=GREENASIA&series=SME'))).toBe(true);
  }, 30000);
});

// Row E-nii-includes-market-maker-stored. Neptune Holidays, prod 28 Dec 2026: stored NII 2.98 counted the
// market maker's 3,68,000 shares; the after-close read said 3.66 on the same total and nothing was rewritten.
describe('a stored category that the reading corrects on an unchanged total', () => {
  const stored = { qibSubscription: '2.46', niiSubscription: '2.98', retailSubscription: '0.24', qibSharesBid: 110400, niiSharesBid: 4246400, retailSharesBid: 764800, qibSharesOffered: 44800, niiSharesOffered: 1427200, retailSharesOffered: 3136000, sharesOffered: 4608000, totalSharesBid: 5121600 };
  const ruled: ScrapedSubscription = { ipoCompanyName: 'Neptune Holidays', totalSubscription: 1.11, sharesOffered: 4608000, totalSharesBid: 5121600, qibSubscription: 2.46, qibSharesOffered: 44800, qibSharesBid: 110400, niiSubscription: 3.66, niiSharesOffered: 1059200, niiSharesBid: 3878400, retailSubscription: 0.24, retailSharesOffered: 3136000, retailSharesBid: 764800, timestamp: '2026-12-21T13:35:00.000Z', exchangeTimed: true };
  const run = async (reading: ScrapedSubscription) => {
    const d = deps({ latest: vi.fn().mockResolvedValue(storedOld({ total: 1.11, hasShares: true, confirmed: false, counts: stored })), fetchFinal: vi.fn().mockResolvedValue(reading) });
    const r = await runFinalSubscriptionPass(d, new Date('2026-12-22T05:00:00Z'));
    return { d, outcome: r.items[0].outcome };
  };

  it('writes the corrected NII', async () => {
    const { d, outcome } = await run(ruled);
    expect(outcome).toBe('WRITTEN');
    expect(d.persist).toHaveBeenCalledWith('ipo-ujin', expect.objectContaining({ niiSubscription: 3.66 }));
    expect(d.confirm).not.toHaveBeenCalled();
  });
  it('keeps the stored row when every category agrees to two decimals', async () => {
    const { d, outcome } = await run({ ...ruled, niiSubscription: 2.975, niiSharesBid: stored.niiSharesBid });
    expect(outcome).toBe('ALREADY_FINAL');
    expect(d.persist).not.toHaveBeenCalled();
  });
  it('keeps the stored row when the reading would take a category off the page', async () => {
    const { d } = await run({ ...ruled, retailSubscription: undefined });
    expect(d.persist).not.toHaveBeenCalled();
  });
});
