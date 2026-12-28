// implements: E-final-sub-base-difference (OD-319): Chittorgarh fills a blank category of a closed SME issue.
import { describe, it, expect } from 'vitest';
import { planSmeCategoryFill, runChittorgarhSmeCategoryFill, type StoredSmeSnapshot } from '../../../src/services/chittorgarh-sme-category-fill.js';
import type { ScrapedSubscription } from '../../../src/utils/validators.js';

// Alps Digital (close 17 Dec 2026): the page's bid book, and the stored NSE reading, both read 24 Dec 2026.
const page = {
  timestamp: '2026-12-17T12:25:00.000Z', totalSubscription: 21.92, sharesOffered: 3200400, totalSharesBid: 70160400,
  qibSubscription: 24.72, niiSubscription: 33.96, retailSubscription: 15.15, bNIISubscription: 40.92, sNIISubscription: 20.16,
} as unknown as ScrapedSubscription;
const blank: StoredSmeSnapshot = {
  totalSubscription: '20.44', sharesOffered: 3445200, totalSharesBid: 70405200,
  qibSubscription: null, niiSubscription: null, retailSubscription: null, bNIISubscription: null, sNIISubscription: null, employeeSubscription: null,
};
const plan = (over: Partial<Parameters<typeof planSmeCategoryFill>[0]> = {}) =>
  planSmeCategoryFill({ closeDate: '2026-12-17', today: '2026-12-24', page, stored: blank, marketMakerShares: 244800, priceBand: { min: 80, max: 80 }, ...over });
const reason = (over: Partial<Parameters<typeof planSmeCategoryFill>[0]> = {}) => {
  const p = plan(over);
  return 'reason' in p ? p.reason : `filled ${p.categories.join(',')}`;
};

describe('planSmeCategoryFill', () => {
  it('fills every blank category when the totals match once the market maker is removed', () => {
    const p = plan();
    expect('values' in p && p.values).toMatchObject({ qibSubscription: 24.72, niiSubscription: 33.96, retailSubscription: 15.15, bNIISubscription: 40.92, sNIISubscription: 20.16 });
    expect('categories' in p && p.categories).toEqual(['qibSubscription', 'niiSubscription', 'retailSubscription', 'bNIISubscription', 'sNIISubscription']);
  });

  it('never replaces a figure that is there, a real zero included', () => {
    const p = plan({ stored: { ...blank, qibSubscription: '3.00', retailSubscription: '0.00' } });
    expect('categories' in p && p.categories).toEqual(['niiSubscription', 'bNIISubscription', 'sNIISubscription']);
  });

  it('leaves a category blank when a stored share count differs from the page', () => {
    const p = plan({ page: { ...page, qibSharesBid: 100, niiSharesBid: 200 } as never, stored: { ...blank, qibSharesBid: 99, niiSharesBid: 200 } });
    expect('categories' in p && p.categories).not.toContain('qibSubscription');
    expect('categories' in p && p.categories).toContain('niiSubscription');
  });

  it('leaves the cells blank, with the reason, when any condition fails', () => {
    expect(reason({ today: '2026-12-17' })).toBe('bidding has not closed');
    expect(reason({ page: null })).toBe('the page has no bid book whose categories add up to its total');
    expect(reason({ page: { ...page, timestamp: '2026-12-17T09:00:00.000Z' } })).toBe('the page bid book is from before bidding closed');
    expect(reason({ marketMakerShares: null })).toBe('the market maker shares are not known');
    expect(reason({ stored: { ...blank, sharesOffered: null } })).toBe('our reading has no share counts to remove the market maker from');
    // Different bids, so a different book (4.16 against 4.39).
    expect(reason({ page: { ...page, totalSubscription: 4.39 }, stored: { ...blank, sharesOffered: 6139200, totalSharesBid: 24592800 }, marketMakerShares: 292800 }))
      .toBe('total differs: ours 4.16 without the market maker, page 4.39');
    expect(reason({ stored: { ...blank, qibSubscription: '1', niiSubscription: '1', retailSubscription: '1', bNIISubscription: '1', sNIISubscription: '1' } }))
      .toBe('no blank category the page can fill');
  });
});

// Harit (NSE SME, close 21 Dec 2026), production reading and its page on 28 Dec: the exchange counts the rupee-sized
// offer at the band floor (114), the page at the offer price (120). The bids are the same book.
const harit = {
  closeDate: '2026-12-21', today: '2026-12-28', marketMakerShares: 292800, priceBand: { min: 114, max: 120 },
  page: {
    timestamp: '2026-12-21T12:24:00.000Z', totalSubscription: 4.39, sharesOffered: 5540400, totalSharesBid: 24300000,
    qibSubscription: 62.84, qibSharesOffered: 52800, qibSharesBid: 3318000,
    niiSubscription: 13.06, niiSharesOffered: 1386000, niiSharesBid: 18097200,
    retailSubscription: 0.7, retailSharesOffered: 4101600, retailSharesBid: 2884800,
  } as unknown as ScrapedSubscription,
  stored: {
    ...blank, totalSubscription: '4.01', sharesOffered: 6139200, totalSharesBid: 24595200,
    qibSharesBid: 3318000, retailSharesBid: 2887200,
  },
};

describe('planSmeCategoryFill: same bids counted on two price bases', () => {
  const run = (over: Partial<Parameters<typeof planSmeCategoryFill>[0]> = {}) => planSmeCategoryFill({ ...harit, ...over });

  it('fills the times and shares bid, and leaves shares offered blank', () => {
    const p = run();
    expect('categories' in p && p.categories).toEqual(['qibSubscription', 'niiSubscription', 'retailSubscription']);
    expect('values' in p && p.values).toEqual({
      qibSubscription: 62.84, qibSharesBid: 3318000, niiSubscription: 13.06, niiSharesBid: 18097200,
      retailSubscription: 0.7, retailSharesBid: 2884800,
    });
  });

  it.each([
    ['the bids are another book', { page: { ...harit.page, totalSharesBid: 24000000, totalSubscription: 4.33 } }],
    ['the price band is not known', { priceBand: { min: null, max: null } }],
    ['the issue has one price, so no floor explains the gap', { priceBand: { min: 120, max: 120 } }],
    ['the page offers fewer shares than the floor price explains', { page: { ...harit.page, sharesOffered: 5000000, totalSubscription: 4.86 } }],
  ])('stays blank when %s', (_label, over) => {
    expect(run(over)).toMatchObject({ reason: expect.stringMatching(/^total differs/) });
  });

  it('keeps a category blank when its stored shares bid is not the same book', () => {
    const p = run({ stored: { ...harit.stored, retailSharesBid: 2500000 } });
    expect('categories' in p && p.categories).toEqual(['qibSubscription', 'niiSubscription']);
  });
});

describe('runChittorgarhSmeCategoryFill: is the linked page this IPO', () => {
  const judged = async (companyName: string, pageName: string) => {
    let filled = false;
    const s = await runChittorgarhSmeCategoryFill({
      loadCandidates: async () => [{ ipoId: 'i', slug: 's', companyName, verifierUrl: 'u', closeDate: '2026-12-23', snapshotId: 'n', marketMakerShares: 1, priceBand: { min: 1, max: 1 } }],
      recentlyRead: async () => false,
      markRead: async () => {},
      fetchHtml: async () => `<script>self.__x("${JSON.stringify([{ company_name: pageName }, { address_1: 'A', email: 'a@acme.in', website: 'https://acme.in/' }]).replace(/"/g, '\\"')}")</script>`,
      pageIsOwn: async () => true,
      fill: async () => { filled = true; return { reason: 'x' }; },
      today: () => '2026-12-24',
      logger: { info: () => {}, warn: () => {} },
    });
    return filled && !s.blank.some((b) => b.includes("is not this IPO's"));
  };

  it('accepts a name that differs only in spacing', async () => {
    expect(await judged('Eco Fuel Systems (India) Limited', 'Ecofuel Systems India Ltd.')).toBe(true);
  });

  it.each([
    ['Eco Fuel Systems (India) Limited', 'Ecofuel Power Systems Ltd.'],
    ['Eco Fuel Systems (India) Limited', 'Ecofuel System India Ltd.'],
    ['Atharva Polyplast Limited', 'Atharva Polymers Ltd.'],
    ['Harit Industries', 'Harita Industries Ltd.'],
  ])('refuses %s for a page of %s', async (stored, page) => {
    expect(await judged(stored, page)).toBe(false);
  });
});

describe('runChittorgarhSmeCategoryFill: how soon a blank is read again', () => {
  it.each([['2026-12-23', 6 * 3600], ['2026-12-01', 7 * 86400]])('an issue closed %s is retried after %i seconds', async (closeDate, seconds) => {
    const marks: number[] = [];
    await runChittorgarhSmeCategoryFill({
      loadCandidates: async () => [{ ipoId: 'i', slug: 's', companyName: 'Acme Ltd', verifierUrl: 'u', closeDate, snapshotId: 'n', marketMakerShares: 1, priceBand: { min: 1, max: 1 } }],
      recentlyRead: async () => false,
      markRead: async (_c, s) => void marks.push(s),
      fetchHtml: async () => `<script>self.__x("${JSON.stringify([{ company_name: 'Acme Ltd' }, { address_1: 'A', email: 'a@acme.in', website: 'https://acme.in/' }]).replace(/"/g, '\\"')}")</script>`,
      pageIsOwn: async () => true,
      fill: async () => ({ reason: 'the page has no bid book whose categories add up to its total' }),
      today: () => '2026-12-24',
      logger: { info: () => {}, warn: () => {} },
    });
    expect(marks).toEqual([seconds]);
  });
});
