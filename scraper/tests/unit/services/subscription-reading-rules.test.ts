import { readFileSync } from 'fs';
import { describe, expect, it, vi } from 'vitest';
import { mapBSESubscription, bseMarketMakerShares } from '../../../src/scrapers/bse-api-scraper.js';
import { createSubscriptionSnapshot } from '../../../src/services/data-persister.js';
import { applySubscriptionReadingRules } from '../../../src/services/subscription-reading-rules.js';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../fixtures/bse/${name}`, import.meta.url), 'utf8'));
const detail = (name: string) => fixture(name).IPONO_0?.[0] ?? Object.values<any>(fixture(name))[0][0];

/** BSE's stored reading of Neptune Holidays, 23 Dec 2026 15:18 IST, as staging's public API served it. */
const neptune = () => ({
  ipoCompanyName: 'Neptune Holidays', totalSubscription: 1.03, totalSharesBid: 4745600, sharesOffered: 4608000,
  qibSubscription: 2.46, qibSharesOffered: 44800, qibSharesBid: 110400,
  niiSubscription: 2.88, niiSharesOffered: 1427200, niiSharesBid: 4107200,
  retailSubscription: 0.17, retailSharesOffered: 3136000, retailSharesBid: 528000,
  marketMakerShares: 368000, timestamp: new Date().toISOString(),
});

function repo(context: { segment: string; listingExchanges: string[]; closeDate?: string | null }) {
  const createSnapshot = vi.fn(async (_row: any) => ({ id: 'snap' }));
  return {
    createSnapshot,
    repository: {
      findLatest: vi.fn(async () => null),
      hasExchangeReading: vi.fn(async () => false),
      findIssueContext: vi.fn(async () => context),
      createSnapshot,
    } as never,
  };
}

describe("BSE's detail gives the SME market maker's reserved shares", () => {
  it('Dove Soft (real BSE detail): 66,00,000 issue less 62,70,000 net offer = 3,30,000', () => {
    expect(bseMarketMakerShares(detail('bse-detail-8015-2026-10-02.json'), {})).toBe(330000);
  });
  it('a gap that is not a market maker portion gives nothing (Nityas Gems, 0.7%)', () => {
    expect(bseMarketMakerShares(detail('bse-detail-8022-2026-10-02.json'), {})).toBeUndefined();
  });
});

describe('an SME reading: the market maker is never part of NII', () => {
  const sme = { segment: 'SME', listingExchanges: ['BSE'], closeDate: '2026-01-01' };

  it('takes the 3,68,000 shares out of NII offered and bid, and leaves the total as the exchange states it', async () => {
    const { repository, createSnapshot } = repo(sme);
    await createSubscriptionSnapshot(repository, 'id', neptune(), { source: 'BSE' });
    expect(createSnapshot.mock.calls[0]![0]).toMatchObject({
      niiSharesOffered: 1059200, niiSharesBid: 3739200, niiSubscription: '3.53',
      totalSubscription: '1.03', sharesOffered: 4608000, totalSharesBid: 4745600, qibSubscription: '2.46',
    });
  });
  it('before the market maker has bid, the NII bids are the public bids as they are', async () => {
    const { repository, createSnapshot } = repo(sme);
    await createSubscriptionSnapshot(repository, 'id', { ...neptune(), niiSharesBid: 14400, niiSubscription: 0.01 }, { source: 'BSE' });
    expect(createSnapshot.mock.calls[0]![0]).toMatchObject({ niiSharesBid: 14400, niiSharesOffered: 1059200, niiSubscription: '0.01' });
  });
  it('an unknown reserved share count leaves NII blank and keeps the rest', async () => {
    const { repository, createSnapshot } = repo(sme);
    await createSubscriptionSnapshot(repository, 'id', { ...neptune(), marketMakerShares: undefined }, { source: 'BSE' });
    const row = createSnapshot.mock.calls[0]![0];
    expect(row.niiSubscription).toBeUndefined();
    expect(row.niiSharesBid).toBeUndefined();
    expect(row).toMatchObject({ qibSubscription: '2.46', retailSubscription: '0.17', totalSubscription: '1.03' });
  });
});

describe('a mainboard IPO on both exchanges', () => {
  const dual = { segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'], closeDate: null };
  const krishna = () => mapBSESubscription(Object.values<any>(fixture('bse-subscription-krishna-8163-2026-12-23.json'))[0], 'Krishna Buildspace')!;

  it("never stores BSE's book alone (real BSE answer: 0.25x of a book that was 0.92x on both)", async () => {
    const { repository, createSnapshot } = repo(dual);
    const stored = await createSubscriptionSnapshot(repository, 'id', { ...krishna(), timestamp: new Date().toISOString() }, { source: 'BSE' });
    expect(stored).toBeNull();
    expect(createSnapshot).not.toHaveBeenCalled();
  });
  it('stores the both-exchange figure, NII unchanged', async () => {
    const { repository, createSnapshot } = repo(dual);
    await createSubscriptionSnapshot(repository, 'id', { ...krishna(), coverage: 'CONSOLIDATED', timestamp: new Date().toISOString() }, { source: 'NSE' });
    expect(createSnapshot.mock.calls[0]![0]).toMatchObject({ scope: 'CONSOLIDATED', niiSharesOffered: 1485000 });
  });
  it("a BSE-only mainboard IPO keeps BSE's figure: it is the whole book", async () => {
    const { repository, createSnapshot } = repo({ segment: 'MAINBOARD', listingExchanges: ['BSE'] });
    await createSubscriptionSnapshot(repository, 'id', { ...krishna(), timestamp: new Date().toISOString() }, { source: 'BSE' });
    expect(createSnapshot).toHaveBeenCalledOnce();
  });
});

describe('a reading with nothing in it', () => {
  // Maharaja Polyfab (BSE SME, fixed price), 23 Dec 2026: 35 stored readings of 0.00x total, NII and
  // retail while the issue had bids.
  const zero = { ipoCompanyName: 'Maharaja Polyfab', totalSubscription: 0, totalSharesBid: 0, niiSubscription: 0, retailSubscription: 0, timestamp: '2026-12-23T10:33:00.000Z' };

  it('is not stored', () => {
    expect(applySubscriptionReadingRules(zero, 'BSE_ONLY', { segment: 'SME', listingExchanges: ['BSE'], closeDate: null })).toEqual({ refused: 'NOTHING_READ' });
  });

  it('keeps a small real figure that rounds to 0.00', () => {
    const small = { ...zero, totalSharesBid: 1200 };
    expect('store' in applySubscriptionReadingRules(small, 'BSE_ONLY', { segment: 'SME', listingExchanges: ['BSE'], closeDate: null })).toBe(true);
  });
});

describe('market maker: has it bid yet?', () => {
  const sme = { segment: 'SME', listingExchanges: ['BSE'], closeDate: '2026-12-23' };
  const at = (niiSharesBid: number, timestamp: string) => {
    const r = applySubscriptionReadingRules({ ...neptune(), niiSharesBid, timestamp }, 'BSE_ONLY', sme);
    if (!('store' in r)) throw new Error('refused');
    return r.store;
  };

  // Neptune, 23 Dec 2026: about 3,99,616 NII shares bid at 11:04 IST, above the reserved 3,68,000,
  // but up only about 1,14,176 since 10:34: the market maker had not bid.
  it('is blank during bidding once the bids reach the reserved count', () => {
    const stored = at(399616, '2026-12-23T05:34:00.000Z');
    expect(stored.niiSubscription).toBeUndefined();
    expect(stored.niiSharesBid).toBeUndefined();
    expect(stored.niiSharesOffered).toBe(1059200);
  });

  it('is the public figure while the bids are below the reserved count', () => {
    expect(at(285440, '2026-12-23T05:04:00.000Z')).toMatchObject({ niiSharesBid: 285440, niiSubscription: 0.27 });
  });

  it('is netted once bidding is over', () => {
    expect(at(4235200, '2026-12-23T11:30:00.000Z')).toMatchObject({ niiSharesBid: 3867200, niiSubscription: 3.65 });
  });

  it('leaves a reading that is not from the BSE book alone', () => {
    const r = applySubscriptionReadingRules(neptune(), null, sme);
    expect(r).toEqual({ store: expect.objectContaining({ niiSharesOffered: 1427200 }) });
  });
});
