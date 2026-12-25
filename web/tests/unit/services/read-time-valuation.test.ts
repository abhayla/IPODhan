import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db/index', () => ({ db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: () => ({}) }));

const h = vi.hoisted(() => ({ receipts: [] as unknown[] }));
vi.mock('@/lib/services/final-figures-read', () => ({
  figureEvidenceOf: async () => ({ documentTypes: ['DRHP', 'RHP'], receipts: h.receipts, adminHeld: new Set() }),
}));
vi.mock('@/lib/repositories/ipo-details-repository', () => ({
  IpoDetailsRepository: class { findByIPO = async () => null; },
}));
vi.mock('@ipodhan/shared/repositories/ipo-valuation-repository', () => ({
  IpoValuationRepository: class { listByIpo = async () => []; },
}));
vi.mock('@ipodhan/shared/repositories/financial-statements-repository', () => ({
  FinancialStatementsRepository: class {
    listByIpo = async () => [{ fiscalYear: 2026, basis: 'RESTATED', periodEnd: null, epsDiluted: '12.00', pat: '100' }];
  },
}));

import { computeValuation } from '@ipodhan/shared/utils/valuation';
import { printedValuation, readTimeValuationFor } from '@/lib/services/read-time-valuation';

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
      issueSize: null,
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

describe('readTimeValuationFor: EPS passes the final-figure rule (OD-281, OD-287)', () => {
  const ipo = { id: 'ipo-1', status: 'OPEN', offeringType: 'IPO', priceRangeMax: 120 } as never;
  const eps = (docType: string) => [
    { tableName: 'financial_statements', rowKey: '2026:RESTATED', fieldName: 'epsDiluted', value: '12.00', docType },
  ];

  it('is blank when only the draft printed the EPS', async () => {
    h.receipts = eps('DRHP');
    expect((await readTimeValuationFor(ipo)).peRatio).toBeNull();
  });

  it('is worked out when the final document printed it', async () => {
    h.receipts = eps('RHP');
    expect((await readTimeValuationFor(ipo)).peRatio).toBe(10);
  });
});

// Sagar Defence Engineering: 98 / 0.49 gave 200.00, the advert prints 201.52 (C37).
describe('no calculated P/E on a diluted EPS under ₹1', () => {
  const run = (epsDiluted: string) =>
    computeValuation({
      priceCap: 98,
      priceFloor: 93,
      issueSize: null,
      sharesPostIssue: null,
      printed: null,
      statements: [{ fiscalYear: 2026, basis: 'RESTATED', periodEnd: null, epsDiluted, pat: '100' }],
      todayIst: '2026-12-25',
    });

  it('leaves the P/E and its floor blank', () => {
    expect(run('0.49')).toEqual({ marketCapCr: null, peRatio: null });
  });

  it('still calculates it from ₹1 upwards', () => {
    expect(run('1.00')).toMatchObject({ peRatio: 98, peRatioFloor: 93, peFiscalYear: 2026 });
  });
});
