import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db/index', () => ({ db: {} }));
vi.mock('@/lib/cache/redis-client', () => ({ getRedisClient: () => ({}) }));
vi.mock('@/lib/repositories/ipo-details-repository', () => ({
  IpoDetailsRepository: class { findByIPO = async () => ({ sharesPostIssue: 1_000_000 }); },
}));
vi.mock('@ipodhan/shared/repositories/ipo-valuation-repository', () => ({
  IpoValuationRepository: class { listByIpo = async () => []; },
}));
vi.mock('@ipodhan/shared/repositories/financial-statements-repository', () => ({
  FinancialStatementsRepository: class {
    listByIpo = async () => [{ fiscalYear: 2025, basis: 'RESTATED', periodEnd: null, epsDiluted: '10.00', pat: '100' }];
  },
}));
const receipts = vi.hoisted(() => ({ docType: 'RHP' }));
vi.mock('@/lib/services/final-figures-read', () => ({
  figureEvidenceOf: async () => ({
    documentTypes: ['RHP'],
    receipts: [{ tableName: 'financial_statements', rowKey: '2025:RESTATED', fieldName: 'epsDiluted', value: '10.00', docType: receipts.docType }],
    adminHeld: new Set<string>(),
  }),
}));

import { readTimeValuationFor } from '@/lib/services/read-time-valuation';

const ipo = { id: 'i1', priceRangeMax: 100, status: 'OPEN', listingDate: null, closeDate: null } as Parameters<typeof readTimeValuationFor>[0];

describe('readTimeValuationFor uses only figures tied to a final document', () => {
  it('gives a P/E from an EPS the final document printed', async () => {
    receipts.docType = 'RHP';
    expect((await readTimeValuationFor(ipo)).peRatio).not.toBeNull();
  });

  it('gives no P/E from an EPS only the draft printed, once the issue is open', async () => {
    receipts.docType = 'DRHP';
    expect((await readTimeValuationFor(ipo)).peRatio).toBeNull();
  });
});
