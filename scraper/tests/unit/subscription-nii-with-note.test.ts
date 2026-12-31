// Requirement 1.31 (D290, OD-397): an NSE SME's NII and bNII are shown as NSE states them, with a note,
// when the market maker's bid is not given apart and the portion is under 1% of NII.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { transformSmeBidDetails, type NSESmeDetailPayload } from '../../src/scrapers/nse-subscription-parser.js';
import { applySubscriptionReadingRules } from '../../src/services/subscription-reading-rules.js';
import { owesSmeNii } from '../../src/services/subscription-count-gaps.js';
import { planSmeCategoryFill } from '../../src/services/chittorgarh-sme-category-fill.js';
import { ScrapedSubscriptionSchema, type ScrapedSubscription } from '../../src/utils/validators.js';
import { runFinalSubscriptionPass, type FinalPassDeps } from '../../src/scheduler/final-subscription-pass.js';

const fixture = (name: string) => JSON.parse(readFileSync(join(__dirname, '../fixtures/nse', name), 'utf8'));

/** Conceptia's book as NSE stated it on 30 Dec 2026: no sub-row is one application for the maker's shares. */
function book(nii: number, bNii: number, maker: number | null = 131200): NSESmeDetailPayload {
  const rest = 117913600 + 935017600;
  return {
    bidDetails: [
      { srNo: '1', noOfshareBid: '117913600', noofapplication: '99' },
      { srNo: '2', noOfshareBid: String(nii), noofapplication: '72183' },
      { srNo: '2.1', noOfshareBid: String(bNii), noofapplication: '46005' },
      { srNo: '2.1(c)', noOfshareBid: '5513600', noofapplication: '416' },
      { srNo: '2.2', noOfshareBid: String(nii - bNii), noofapplication: '26178' },
      { srNo: '3', noOfshareBid: '935017600', noofapplication: '292193' },
      { srNo: null, noOfshareBid: String(rest + nii), noofapplication: '364475' },
    ],
    issueInfo: { dataList: [{ value: maker === null ? 'Fresh issue of up to 26,01,600 Equity Shares' : `(including Market Maker portion of ${maker.toLocaleString('en-IN')} Equity Shares)` }] },
    demandGraph: { totalIssueSize: '1865600', noOfTimesIssueSubscribed: '965.23' },
  };
}
const read = (d: NSESmeDetailPayload) => transformSmeBidDetails(d, 'CONCEPTIA', 'Conceptia Technologies')!;

describe('NSE SME NII with the market maker note (requirement 1.31)', () => {
  it('keeps NII and bNII as NSE states them, marked, when the portion is under 1% of NII', () => {
    expect(read(book(747808000, 612292800))).toMatchObject({ niiSharesBid: 747808000, bNiiSharesBid: 612292800, niiMayIncludeMarketMaker: true });
  });
  it.each([
    ['exactly 1%', 13120000, 131200],
    ['above 1%', 10000000, 131200],
    ['of unknown size', 747808000, null],
  ])('leaves both blank and unmarked when the portion is %s', (_l, nii, maker) => {
    const r = read(book(nii, nii - 100000, maker));
    expect(r.niiSharesBid).toBeUndefined();
    expect(r.bNiiSharesBid).toBeUndefined();
    expect(r.niiMayIncludeMarketMaker).toBeUndefined();
  });
  it('a later reading whose NII is no longer large enough carries neither the figure nor the mark', () => {
    expect(read(book(13120100, 12000000)).niiMayIncludeMarketMaker).toBe(true);
    const later = read(book(13119900, 12000000));
    expect([later.niiSharesBid, later.niiMayIncludeMarketMaker]).toEqual([undefined, undefined]);
  });
  it('subtracts a bid NSE gives apart, with no mark (Eventions)', () => {
    const r = transformSmeBidDetails(fixture('ipo-detail-EVENTIONS.live-2026-10-03.json'), 'EVENTIONS', 'Eventions')!;
    expect(r).toMatchObject({ niiSharesBid: 63600, bNiiSharesBid: 19200 });
    expect(r.niiMayIncludeMarketMaker).toBeUndefined();
  });
  it('the mark passes the validator and the write rules', () => {
    const parsed = ScrapedSubscriptionSchema.parse(read(book(747808000, 612292800)));
    const ruled = applySubscriptionReadingRules(parsed, 'NSE_ONLY', { segment: 'SME', listingExchanges: ['NSE'], closeDate: '2026-12-30' });
    expect(ruled).toMatchObject({ store: { niiMayIncludeMarketMaker: true, niiSharesBid: 747808000 } });
  });
  it.each([
    ['SME', 'BSE_ONLY' as const, ['BSE']],
    ['MAINBOARD', 'CONSOLIDATED' as const, ['NSE', 'BSE']],
  ])('the write rules never mark a %s %s reading', (segment, scope, listingExchanges) => {
    const reading: ScrapedSubscription = {
      ipoCompanyName: 'x', totalSubscription: 2, niiSubscription: 3, niiSharesOffered: 500, niiSharesBid: 1300,
      marketMakerShares: 1, timestamp: '2026-12-30T12:00:00.000Z',
    };
    const ruled = applySubscriptionReadingRules(reading, scope, { segment, listingExchanges, closeDate: '2026-12-30' });
    expect('store' in ruled && ruled.store.niiMayIncludeMarketMaker).toBeUndefined();
  });
});

describe('an IPO closed within 7 days whose NII was left out is asked again', () => {
  const stored = { scope: 'NSE_ONLY', niiSubscription: null, niiSharesBid: null, sNiiSharesBid: 135515200 };
  it('owes NII up to 7 days after close, not after, and not once it is stored', () => {
    expect(owesSmeNii(stored, '2026-12-30', '2027-01-06')).toBe(true);
    expect(owesSmeNii(stored, '2026-12-30', '2027-01-07')).toBe(false);
    expect(owesSmeNii({ ...stored, niiSharesBid: 1 }, '2026-12-30', '2026-12-31')).toBe(false);
    expect(owesSmeNii({ ...stored, scope: 'BSE_ONLY' }, '2026-12-30', '2026-12-31')).toBe(false);
    expect(owesSmeNii({ ...stored, sNiiSharesBid: null }, '2026-12-30', '2026-12-31')).toBe(false);
  });

  const answer = () => ({ ...read(book(747808000, 612292800)), timestamp: '2026-12-30T13:30:00.000Z', exchangeTimed: true });
  const run = async (over: Partial<FinalPassDeps>) => {
    const fetched = answer();
    const { niiSharesBid, bNiiSharesBid, niiMayIncludeMarketMaker, ...counts } = fetched;
    const d: FinalPassDeps = {
      heldCorrection: vi.fn().mockResolvedValue(null), holdCorrection: vi.fn().mockResolvedValue(undefined),
      loadCandidates: vi.fn().mockResolvedValue([{ id: 'c', companyName: 'Conceptia', symbol: 'CONCEPTIA', closeDate: '2026-12-30', unproven: true }]),
      isDone: vi.fn().mockResolvedValue(false), claimAttempt: vi.fn().mockResolvedValue(1), markDone: vi.fn().mockResolvedValue(undefined),
      fetchFinal: vi.fn().mockResolvedValue(fetched),
      latest: vi.fn().mockResolvedValue({ id: 's0', total: fetched.totalSubscription, at: fetched.timestamp, hasShares: false, confirmed: false, counts }),
      confirm: vi.fn(), persist: vi.fn().mockResolvedValue('s1'), isProtected: vi.fn().mockResolvedValue(false), ...over,
    };
    const summary = await runFinalSubscriptionPass(d, new Date('2027-01-03T05:00:00Z'));
    return { d, fetched, outcome: summary.items[0]!.outcome };
  };
  it('writes the reading that now carries NII', async () => {
    const { d, fetched, outcome } = await run({});
    expect(outcome).toBe('WRITTEN');
    expect(d.persist).toHaveBeenCalledWith('c', fetched);
  });
  it('leaves an admin-held subscription alone', async () => {
    const { d, outcome } = await run({ isProtected: vi.fn().mockResolvedValue(true) });
    expect(outcome).toBe('PROTECTED');
    expect(d.persist).not.toHaveBeenCalled();
  });
});

describe('the after-close Chittorgarh fill over a marked NII', () => {
  const stored = read(book(747808000, 612292800));
  const blank = { qibSubscription: null, niiSubscription: null, retailSubscription: null, employeeSubscription: null, bNIISubscription: null, sNIISubscription: null };
  const page = {
    ...stored, totalSubscription: 1, totalSharesBid: 0, timestamp: '2026-12-30T13:30:00.000Z',
    niiSubscription: 2000, niiSharesOffered: 373838, niiSharesBid: 747676800, bNIISubscription: 2400, bNiiSharesBid: 612161600,
  };
  const plan = (over: object = {}) => planSmeCategoryFill({
    closeDate: '2026-12-30', today: '2026-12-31', marketMakerShares: 131200,
    page: { ...page, totalSubscription: Math.round(((stored.totalSharesBid! - 131200) / (stored.sharesOffered! - 131200)) * 100) / 100 },
    stored: { ...blank, ...stored, ...blank, totalSubscription: stored.totalSubscription, sharesOffered: stored.sharesOffered!, totalSharesBid: stored.totalSharesBid!, ...over },
  });
  it('replaces the marked counts with its own, which leave the maker out, and clears the mark', () => {
    expect(plan()).toMatchObject({ values: { niiSubscription: 2000, niiSharesBid: 747676800, bNiiSharesBid: 612161600 }, clearsMarketMakerNote: true });
  });
  it('keeps the mark while a bNII count of ours stays', () => {
    const p = planSmeCategoryFill({
      closeDate: '2026-12-30', today: '2026-12-31', marketMakerShares: 131200,
      page: { ...page, bNIISubscription: undefined, bNiiSharesBid: undefined, totalSubscription: Math.round(((stored.totalSharesBid! - 131200) / (stored.sharesOffered! - 131200)) * 100) / 100 },
      stored: { ...blank, ...stored, ...blank, totalSubscription: stored.totalSubscription, sharesOffered: stored.sharesOffered!, totalSharesBid: stored.totalSharesBid! },
    });
    expect(p).toMatchObject({ categories: expect.arrayContaining(['niiSubscription']) });
    expect(p).not.toHaveProperty('clearsMarketMakerNote');
  });
});
