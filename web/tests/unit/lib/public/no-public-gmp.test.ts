/**
 * OD-172 (SEBI PR No. 76/2026): no grey market premium leaves the public web surface.
 * Covers the choke points the hotfix relies on: the field omission every public IPO
 * read passes through, the stored-rationale scrub, the GMP-free star rating, and the
 * two retired GMP routes answering 410.
 */
import { describe, it, expect } from 'vitest';
import { omitGmpFields, scrubGmpFromRationale } from '@/lib/public/omit-gmp-fields';
import { calculateIPORating } from '@/lib/utils/rating-calculator';
import { GET as gmpHistoryGET } from '@/app/api/gmp/history/[ipoId]/route';
import { GET as gmpLatestGET } from '@/app/api/ipos/[slug]/gmp/latest/route';
import type { IPO, Subscription } from '@/lib/db/types';

describe('omitGmpFields', () => {
  it('drops every gmp* key at any depth and keeps everything else', () => {
    const listedAt = new Date('2026-12-01T04:30:00.000Z');
    const input = {
      id: 'a',
      gmpPrice: '12.50',
      gmpPercentageHistorical: '4.1',
      gmpUpdatedAtHistorical: listedAt,
      listingDate: listedAt,
      gmpRecords: [{ gmp: 10 }],
      subscriptions: [{ totalSubscription: '3.2', nested: { latestGmp: 9 } }],
      ipoScore: { totalScore: 70 },
    };
    const out = omitGmpFields(input);

    expect(JSON.stringify(out)).not.toMatch(/gmp/i);
    expect(out.listingDate).toBe(listedAt);
    expect(out.subscriptions[0].totalSubscription).toBe('3.2');
    expect(out.ipoScore).toEqual({ totalScore: 70 });
    // The input (possibly a shared cached object) is not mutated.
    expect(input.gmpPrice).toBe('12.50');
  });

  it('leaves Good Manufacturing Practice wording in descriptions untouched', () => {
    const row = { companyDescription: 'Runs a WHO-GMP certified plant.' };
    expect(omitGmpFields(row)).toEqual(row);
  });

  it('scrubs GMP clauses from a stored ratingRationale', () => {
    const out = omitGmpFields({
      ratingRationale:
        'Strong rating (4.0/5) driven by excellent subscription (25.0x), positive GMP (₹120, +40%), Strong financials with 20% revenue growth. attractive valuation vs peers.',
    });
    expect(out.ratingRationale).toBe(
      'Strong rating (4.0/5) driven by excellent subscription (25.0x), Strong financials with 20% revenue growth. attractive valuation vs peers.'
    );
  });
});

describe('scrubGmpFromRationale', () => {
  it('removes a grey-market strength or concern and an emptied list label', () => {
    expect(
      scrubGmpFromRationale(
        'Moderately attractive IPO. Strengths: Strong grey market premium, Solid business fundamentals. Concerns: Weak or negative grey market premium.'
      )
    ).toBe('Moderately attractive IPO. Strengths: Solid business fundamentals.');
  });

  it('drops a sentence that still names GMP in an unknown shape, and returns null when nothing is left', () => {
    expect(scrubGmpFromRationale('Good issue. GMP looks hot today.')).toBe('Good issue.');
    expect(scrubGmpFromRationale('GMP is ₹40.')).toBeNull();
  });

  it('returns text with no GMP mention unchanged', () => {
    expect(scrubGmpFromRationale('High-risk IPO.')).toBe('High-risk IPO.');
    expect(scrubGmpFromRationale(null)).toBeNull();
  });
});

describe('calculateIPORating without GMP', () => {
  const ipo = {
    issueSize: '3000',
    segment: 'MAINBOARD',
    sector: 'Technology',
    priceRangeMin: 100,
    priceRangeMax: 110,
    companyDescription: 'market leader',
  } as unknown as IPO;

  it('has no gmpScore factor and no grey market wording', () => {
    const result = calculateIPORating(ipo, null, [
      { qibSubscription: '20', niiSubscription: '12', retailSubscription: '6', totalSubscription: '60' } as unknown as Subscription,
    ]);
    expect(result.factors).not.toHaveProperty('gmpScore');
    expect(JSON.stringify(result)).not.toMatch(/\bgmp|grey market/i);
  });

  it('gives an empty subscription list no weight (same as none)', () => {
    expect(calculateIPORating(ipo, null, []).score).toBe(calculateIPORating(ipo, null, null).score);
    expect(calculateIPORating(ipo, null, null).confidence).toBe(50);
  });
});

describe('retired GMP routes', () => {
  it.each([
    ['/api/gmp/history/[ipoId]', gmpHistoryGET],
    ['/api/ipos/[slug]/gmp/latest', gmpLatestGET],
  ])('%s answers 410 Gone with no GMP in the body', async (_route, handler) => {
    const res = handler();
    expect(res.status).toBe(410);
    expect(JSON.stringify(await res.json())).not.toMatch(/gmp|grey/i);
  });
});
