// implements: E-final-sub-base-difference (OD-319): Chittorgarh fills a blank category of a closed SME issue.
import { describe, it, expect } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { makeChittorgarhSmeCategoryDeps, planSmeCategoryFill, runChittorgarhSmeCategoryFill, type StoredSmeSnapshot } from '../../../src/services/chittorgarh-sme-category-fill.js';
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
  planSmeCategoryFill({ closeDate: '2026-12-17', today: '2026-12-24', page, stored: blank, marketMakerShares: 244800, ...over });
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
    // Harit: NSE counts a rupee-sized issue at the band floor, so the totals differ (4.16 against 4.39).
    expect(reason({ page: { ...page, totalSubscription: 4.39 }, stored: { ...blank, sharesOffered: 6139200, totalSharesBid: 24592800 }, marketMakerShares: 292800 }))
      .toBe('total differs: ours 4.16 without the market maker, page 4.39');
    expect(reason({ stored: { ...blank, qibSubscription: '1', niiSubscription: '1', retailSubscription: '1', bNIISubscription: '1', sNIISubscription: '1' } }))
      .toBe('no blank category the page can fill');
  });
});

describe('runChittorgarhSmeCategoryFill: is the linked page this IPO', () => {
  const judged = async (companyName: string, pageName: string) => {
    let filled = false;
    const s = await runChittorgarhSmeCategoryFill({
      loadCandidates: async () => [{ ipoId: 'i', slug: 's', companyName, verifierUrl: 'u', closeDate: '2026-12-23', snapshotId: 'n', marketMakerShares: 1 }],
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
      loadCandidates: async () => [{ ipoId: 'i', slug: 's', companyName: 'Acme Ltd', verifierUrl: 'u', closeDate, snapshotId: 'n', marketMakerShares: 1 }],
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

describe('SME category fill candidates: closed at most 30 days ago (requirement 1.17, lock rule)', () => {
  it('asks only for issues closed inside 30 days of the India date it is given', async () => {
    const asked: Array<{ sql: string; params: unknown[] }> = [];
    const db = { execute: async (q: never) => { asked.push(new PgDialect().sqlToQuery(q)); return { rows: [] }; } };
    const deps = makeChittorgarhSmeCategoryDeps({ db: db as never, redis: {} as never, fetchHtml: async () => '', logger: { info: () => {}, warn: () => {} } });
    await deps.loadCandidates('2026-12-24');
    expect(asked[0].sql).toMatch(/i\.close_date < \$\d+::date\s+and i\.close_date >= \$\d+::date - \$\d+::int/);
    expect(asked[0].params).toEqual(['2026-12-24', '2026-12-24', 30]);
  });
});
