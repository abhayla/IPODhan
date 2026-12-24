import { describe, expect, it } from 'vitest';
import { applySubscriptionReadingRules } from '../../../src/services/subscription-reading-rules.js';
import { parseNSESubscriptionTableRows } from '../../../src/scrapers/nse-subscription-parser.js';

const sme = { segment: 'SME', listingExchanges: ['NSE'], closeDate: '2026-12-21' };
const stored = (reading: Record<string, unknown>) => {
  const ruled = applySubscriptionReadingRules(reading as never, 'NSE_ONLY', sme);
  return 'store' in ruled ? ruled.store : ruled;
};

describe('a category 0 is stored only when the exchange reported the category (E-sme-sub-zero)', () => {
  it('Harit Industries, 21 Dec (stored row on production): three 0.00 with a 4.01 total and no category counts are not stored', () => {
    const out = stored({
      ipoCompanyName: 'Harit Industries', totalSubscription: 4.01, sharesOffered: 6139200, totalSharesBid: 24592800,
      qibSubscription: 0, niiSubscription: 0, retailSubscription: 0, timestamp: '2026-12-21T12:35:08.000Z',
    });
    expect(out).toMatchObject({ totalSubscription: 4.01, sharesOffered: 6139200 });
    for (const key of ['qibSubscription', 'niiSubscription', 'retailSubscription']) expect(out).not.toHaveProperty(key);
  });

  it('a category with no shares offered does not apply: neither the 0 nor the zero counts are stored', () => {
    const out = stored({
      ipoCompanyName: 'Fixed Price SME', totalSubscription: 2.33, qibSubscription: 0, qibSharesOffered: 0, qibSharesBid: 0,
      retailSubscription: 3.1, retailSharesOffered: 1000, timestamp: '2026-12-21T12:00:00.000Z',
    });
    expect(out).not.toHaveProperty('qibSubscription');
    expect(out).not.toHaveProperty('qibSharesOffered');
    expect(out).not.toHaveProperty('qibSharesBid');
    expect(out).toMatchObject({ retailSubscription: 3.1 });
  });

  it('a real zero from the exchange (shares offered, none bid) stays 0', () => {
    const out = stored({
      ipoCompanyName: 'Real Zero', totalSubscription: 0.5, qibSubscription: 0, qibSharesOffered: 44800, qibSharesBid: 0,
      timestamp: '2026-12-21T12:00:00.000Z',
    });
    expect(out).toMatchObject({ qibSubscription: 0, qibSharesOffered: 44800, qibSharesBid: 0 });
  });
});

describe('NSE detail-page table (browser fallback)', () => {
  it('a category the table does not list stays absent, not 0', () => {
    const sub = parseNSESubscriptionTableRows(
      [{ category: 'Retail Individual Investors', value: '3.20x' }, { category: 'Total', value: '2.10x' }],
      'X', 'X Ltd'
    );
    expect(sub).toMatchObject({ retailSubscription: 3.2, totalSubscription: 2.1 });
    expect(sub).not.toHaveProperty('qibSubscription');
    expect(sub).not.toHaveProperty('niiSubscription');
  });

  it('a table with no Total row is not a reading (the largest category is not the total)', () => {
    expect(parseNSESubscriptionTableRows([{ category: 'QIB', value: '3.20' }], 'X', 'X Ltd')).toBeNull();
  });
});
