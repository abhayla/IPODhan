import { describe, expect, it, vi } from 'vitest';
import { gateFinancialData, gateStatements } from '@ipodhan/shared/utils/final-figures';

vi.mock('@/lib/db/index', () => ({ db: {} }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));
vi.mock('@ipodhan/shared/repositories/final-figure-evidence', () => ({
  loadFigureEvidence: vi.fn().mockRejectedValue(new Error('connection terminated')),
  loadFigureEvidenceFor: vi.fn().mockRejectedValue(new Error('connection terminated')),
}));

import { figureEvidenceFor, figureEvidenceOf } from '@/lib/services/final-figures-read';

const row = { fiscalYear: 2025, basis: 'RESTATED', unit: 'MILLION', revenue: '586.69', epsDiluted: '8.17' };
const data = { netWorth: '23.72', eps: '8.17', marketCap: '400.00' };
const listedLongAgo = { id: 'a', status: 'LISTED', listingDate: '2024-01-05' };

describe('figure evidence that cannot be read (E-doc-figure-gate-edges)', () => {
  it('shows every statement figure blank, also on an IPO listed more than 30 days', async () => {
    const evidence = await figureEvidenceOf(listedLongAgo);
    expect(gateStatements(listedLongAgo, [row], evidence)[0]).toEqual({ ...row, revenue: null, epsDiluted: null });
    expect(gateFinancialData(listedLongAgo, data, evidence)).toEqual({ netWorth: null, eps: null, marketCap: '400.00' });
  });

  it('does the same for many IPOs at once', async () => {
    const map = await figureEvidenceFor({ execute: vi.fn() }, ['a', 'b']);
    for (const id of ['a', 'b']) {
      expect(gateStatements(listedLongAgo, [row], map.get(id)!)[0].revenue).toBeNull();
    }
  });
});
