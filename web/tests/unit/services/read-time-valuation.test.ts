import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db/index', () => ({ db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: () => ({}) }));

import { computeValuation } from '@ipodhan/shared/utils/valuation';
import { printedValuation } from '@/lib/services/read-time-valuation';

const advert = {
  pricingEvent: 'PRICE_BAND_AD',
  priceCap: '134',
  mcapAtFloor: '5645850000',
  mcapAtCap: '6004320000',
  peAtFloor: '16.84',
  peAtCap: '17.91',
};
// An RHP is stored under PROSPECTUS and can carry share counts only.
const sharesOnly = {
  pricingEvent: 'PROSPECTUS',
  priceCap: '134',
  mcapAtFloor: null,
  mcapAtCap: null,
  peAtFloor: null,
  peAtCap: null,
};
const statements = [{ fiscalYear: 2026, basis: 'RESTATED', periodEnd: null, epsDiluted: '12.00', pat: '100' }];

describe('printedValuation (OD-284 cross-check)', () => {
  it('keeps the advert figures when the prospectus row prints none, so a mismatch stays blank', () => {
    const out = computeValuation({
      priceCap: 150,
      sharesPostIssue: 44808340,
      printed: printedValuation([sharesOnly, advert]),
      statements,
      todayIst: '2026-12-23',
    });
    expect(out).toEqual({ marketCapCr: null, peRatio: null });
  });

  it('takes each figure from the newest document that prints it', () => {
    const picked = printedValuation([advert, { ...sharesOnly, peAtCap: '18.00' }]);
    expect(picked).toMatchObject({ pricingEvent: 'PROSPECTUS', peAtCap: '18.00', mcapAtCap: '6004320000', mcapAtFloor: '5645850000' });
  });
});
