/**
 * GitHub #139 — listing-performance planning core.
 *
 * Root cause: the updater read `nseData.listingPrice`, a field NSE's
 * /api/public-past-issues has NEVER returned (verified live: 0 of 1411 records
 * carry it). So `listing_price` and `listing_gain_percent` were null for EVERY
 * IPO, and prod's NOT NULL columns rejected all 243 upserts, every cycle.
 *
 * The fix sources the real day-1 close from Chittorgarh report-25 and SKIPS an
 * IPO with no usable price instead of attempting a doomed all-null write.
 */
import { describe, it, expect } from 'vitest';
import { planListingPerformanceUpdates, weakMatchOnAnotherListingDate } from '../../../src/scrapers/listing-performance-plan.js';
import type { ChittorgarhListingRow } from '../../../src/scrapers/chittorgarh-listing-scraper.js';
import type { StuckIpo } from '../../../src/services/listing-reconciliation.js';

const ipo = (over: Partial<StuckIpo> = {}): StuckIpo => ({
  id: 'ipo-1',
  companyName: 'Shiprocket Ltd.',
  slug: 'shiprocket-ltd',
  symbol: 'SHIPROCKET',
  isin: 'INE0TEST01011',
  segment: 'MAINBOARD',
  offeringType: 'IPO',
  status: 'LISTED',
  openDate: '2026-08-12',
  closeDate: '2026-08-14',
  listingDate: '2026-08-19',
  priceRangeMax: 97,
  issueSize: 100,
  ...over,
});

const cgRow = (over: Partial<ChittorgarhListingRow> = {}): ChittorgarhListingRow => ({
  companyName: 'Shiprocket Ltd.',
  slug: 'shiprocket-ltd',
  isin: 'INE0TEST01011',
  bseScripCode: '544999',
  nseSymbol: 'SHIPROCKET',
  listingDate: '19-Aug-2026',
  issuePrice: 97,
  listingClose: 122.5,
  listingGainPct: 26.29,
  currentBse: 130,
  currentNse: 130.4,
  currentGainPct: 34.02,
  ...over,
});

describe('planListingPerformanceUpdates (#139)', () => {
  it('produces a record with a REAL day-1 listing price, never null', () => {
    const { records } = planListingPerformanceUpdates([ipo()], [cgRow()]);

    expect(records).toHaveLength(1);
    expect(records[0].record.listingPrice).toBe(122.5);
    expect(records[0].record.issuePrice).toBe(97);
    // (122.5 - 97) / 97 * 100 = 26.29%
    expect(records[0].record.listingGainPercent).toBe('26.29');
  });

  it('NEVER emits a record whose listing_price is null (the 23502 that broke prod)', () => {
    const { records } = planListingPerformanceUpdates(
      [ipo(), ipo({ id: 'ipo-2', companyName: 'No Match Ltd.', slug: 'no-match', isin: 'INE0NOMATCH1', symbol: 'NOMATCH' })],
      [cgRow()]
    );

    for (const r of records) {
      expect(r.record.listingPrice).not.toBeNull();
      expect(r.record.listingPrice).not.toBeUndefined();
    }
  });

  it('SKIPS an unmatched IPO instead of counting it as a failure', () => {
    const unmatched = ipo({ id: 'ipo-2', companyName: 'No Match Ltd.', slug: 'no-match', isin: 'INE0NOMATCH1', symbol: 'NOMATCH' });

    const { records, skipped } = planListingPerformanceUpdates([ipo(), unmatched], [cgRow()]);

    expect(records.map(r => r.ipo.id)).toEqual(['ipo-1']);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ ipoId: 'ipo-2', reason: 'no-listing-source-match' });
  });

  it('matches by ISIN even when the symbol disagrees (highest-confidence key wins)', () => {
    const renamed = ipo({ symbol: 'OLDSYM' });

    const { records } = planListingPerformanceUpdates([renamed], [cgRow()]);

    expect(records).toHaveLength(1);
    expect(records[0].matchMethod).toBe('isin');
  });

  it('rejects an implausible listing gain rather than publishing garbage', () => {
    // 97 -> 9999 would be a +10,208% "gain": a source/parse defect, not a real IPO.
    const { records, skipped } = planListingPerformanceUpdates([ipo()], [cgRow({ listingClose: 9999, listingGainPct: null })]);

    expect(records).toHaveLength(0);
    expect(skipped[0]).toMatchObject({ ipoId: 'ipo-1', reason: 'implausible-listing-gain' });
  });

  it('is a no-op (all skipped, zero records) when the source returns nothing', () => {
    const { records, skipped } = planListingPerformanceUpdates([ipo()], []);

    expect(records).toHaveLength(0);
    expect(skipped).toHaveLength(1);
  });
});

describe('planListingPerformanceUpdates: what the report may not touch (A38 review)', () => {
  it('keeps a listing price an exchange read or an admin wrote', () => {
    for (const dataSource of ['NSE_PAST_API', 'MANUAL']) {
      const stored = new Map([['ipo-1', { dataSource, listingPrice: '120.00' }]]);
      const plan = planListingPerformanceUpdates([ipo()], [cgRow()], stored);
      expect(plan.records).toHaveLength(0);
      expect(plan.skipped).toEqual([
        { ipoId: 'ipo-1', companyName: 'Shiprocket Ltd.', reason: 'kept-exchange-or-admin-price' },
      ]);
    }
  });

  it('still corrects its own earlier figure and fills a blank', () => {
    const own = new Map([['ipo-1', { dataSource: 'SCRAPER', listingPrice: '100.00' }]]);
    expect(planListingPerformanceUpdates([ipo()], [cgRow()], own).records).toHaveLength(1);
    const blankAdmin = new Map([['ipo-1', { dataSource: 'MANUAL', listingPrice: null }]]);
    expect(planListingPerformanceUpdates([ipo()], [cgRow()], blankAdmin).records).toHaveLength(1);
    expect(planListingPerformanceUpdates([ipo()], [cgRow()]).records).toHaveLength(1);
  });

  it('does not give an FPO or rights row the IPO listing price of the same company', () => {
    const plan = planListingPerformanceUpdates([ipo({ offeringType: 'FPO' })], [cgRow()]);
    expect(plan.records).toHaveLength(0);
    expect(plan.skipped[0].reason).toBe('not-an-ipo');
  });

  describe('a match by name or slug alone must agree on the listing date', () => {
    const weak = { isin: null, symbol: null };
    const weakRow = { isin: null, nseSymbol: null };

    it('refuses the listing price of another listing of the same name, years apart', () => {
      const plan = planListingPerformanceUpdates(
        [ipo({ ...weak, listingDate: '2026-08-19' })],
        [cgRow({ ...weakRow, listingDate: '14-Mar-2024' })]
      );
      expect(plan.records).toHaveLength(0);
      expect(plan.skipped[0].reason).toBe('listing-date-mismatch');
    });

    it('accepts a date a few days off (a tentative date) and a row with no stored date', () => {
      const near = planListingPerformanceUpdates([ipo({ ...weak })], [cgRow({ ...weakRow, listingDate: '24-Aug-2026' })]);
      expect(near.records).toHaveLength(1);
      const undated = planListingPerformanceUpdates([ipo({ ...weak, listingDate: null })], [cgRow({ ...weakRow })]);
      expect(undated.records).toHaveLength(1);
    });

    it('takes the row of the right date when two same-named listings are in the report', () => {
      const plan = planListingPerformanceUpdates(
        [ipo({ ...weak, listingDate: '2026-08-19' })],
        [cgRow({ ...weakRow, listingDate: '14-Mar-2024', listingClose: 11 }), cgRow({ ...weakRow, listingClose: 123.4 })]
      );
      expect(plan.records).toHaveLength(1);
      expect(Number(plan.records[0].record.listingPrice)).toBe(123.4);
    });

    it('draws the line at 45 days', () => {
      expect(weakMatchOnAnotherListingDate('name', '2026-08-19', '03-Oct-2026')).toBe(false);
      expect(weakMatchOnAnotherListingDate('slug', '2026-08-19', '04-Oct-2026')).toBe(true);
      expect(weakMatchOnAnotherListingDate('isin', '2026-08-19', '04-Oct-2028')).toBe(false);
    });

    it('does not apply to an ISIN or symbol match: our own date may be the wrong one', () => {
      const plan = planListingPerformanceUpdates([ipo({ listingDate: '2026-01-05' })], [cgRow()]);
      expect(plan.records).toHaveLength(1);
    });
  });

  describe('the same name spaced differently (Acme Universal Safezone9)', () => {
    const ours = { isin: null, symbol: null, slug: 'acme-universal-safezone9-ltd', companyName: 'Acme Universal Safezone9 Limited', listingDate: '2026-10-06' };
    const theirs = { isin: null, nseSymbol: null, slug: 'acme-universal-safezone-9-ipo', companyName: 'Acme Universal Safezone 9 Ltd.', listingDate: '06-Oct-2026' };

    it('is matched when the listing dates agree', () => {
      const plan = planListingPerformanceUpdates([ipo(ours)], [cgRow(theirs)]);
      expect(plan.records).toHaveLength(1);
    });

    it('is refused with no stored listing date, or a date far away', () => {
      expect(planListingPerformanceUpdates([ipo({ ...ours, listingDate: null })], [cgRow(theirs)]).records).toHaveLength(0);
      expect(planListingPerformanceUpdates([ipo({ ...ours, listingDate: '2025-01-10' })], [cgRow(theirs)]).records).toHaveLength(0);
    });

    it('never beats an exact name row', () => {
      const exact = cgRow({ ...theirs, companyName: 'Acme Universal Safezone9 Ltd', listingClose: 77 });
      const plan = planListingPerformanceUpdates([ipo(ours)], [cgRow({ ...theirs, listingClose: 55 }), exact]);
      expect(Number(plan.records[0].record.listingPrice)).toBe(77);
    });
  });
});

describe('a row whose listing price came from an exchange daily file (listing price = opening price)', () => {
  it('is left alone by the report, whatever its data_source', () => {
    const stored = new Map([['ipo-1', { dataSource: 'SCRAPER', listingPrice: 175.1, listingOpenPrice: '175.10' }]]);
    const plan = planListingPerformanceUpdates([ipo()], [cgRow()], stored);
    expect(plan.records).toHaveLength(0);
    expect(plan.skipped[0].reason).toBe('kept-exchange-or-admin-price');
  });
});

describe('planListingPerformanceUpdates: issue price for an exchange-backed row with no gain', () => {
  const stored = new Map([
    ['ipo-1', { dataSource: 'SCRAPER', listingPrice: 110.3, listingOpenPrice: '110.30', listingGainPercent: null }],
  ]);
  it('passes on only the issue price the report states, keeping the open', () => {
    const plan = planListingPerformanceUpdates([ipo()], [cgRow({ issuePrice: 110, listingClose: 104.8 })], stored);
    expect(plan.records.map((r) => r.record)).toEqual([{ ipoId: 'ipo-1', listingPrice: 110.3, issuePrice: 110 }]);
  });
  it('passes on nothing when the report states no issue price (never the band cap)', () => {
    const plan = planListingPerformanceUpdates([ipo()], [cgRow({ issuePrice: null })], stored);
    expect(plan.records).toHaveLength(0);
  });
});
