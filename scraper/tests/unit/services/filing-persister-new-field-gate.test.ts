/**
 * D56: every write the filing persister makes of a new page field runs the new-field check first. With
 * WRITE_GATE_ENFORCE_NEW_FIELDS=enforce a refused value is not written; with it off, everything is written.
 * Issue sizes and share counts are the real Conceptia Technologies SME offer (26,01,600 shares at Rs 81).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/services/data-persister.js', () => ({ upsertIPO: vi.fn(async () => 'ipo-id') }));
vi.mock('../../../src/utils/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { NEW_FIELD_ENFORCE_FLAG } from '@ipodhan/shared/write-path';
import { upsertIPO } from '../../../src/services/data-persister.js';
import { persistFilingExtraction, type FilingExtraction, type FilingPersisterDeps } from '../../../src/services/filing-persister';

function extraction(values: Record<string, unknown>): FilingExtraction {
  const fields: FilingExtraction['fields'] = {};
  for (const [k, v] of Object.entries(values)) fields[k] = { value: v, page: 1, check: { name: `${k}_check`, passed: true } };
  return { doc_type: 'RHP', source_doc: 'rhp.pdf', pages: 3, extraction_status: 'OK', unit: 'lakhs', fiscal_years: [2026, 2025, 2024], fields };
}

async function persist(values: Record<string, unknown>) {
  const details = vi.fn(async () => undefined);
  const statements = vi.fn(async (r: unknown) => r);
  const valuation = vi.fn(async (r: unknown) => r);
  const peers = vi.fn(async () => []);
  const deps = {
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: 'i', companyName: 'Conceptia Technologies Limited', slug: 'conceptia-technologies', segment: 'SME', offeringType: 'IPO', status: 'UPCOMING',
        listingExchanges: ['BSE'], priceRangeMin: 77, priceRangeMax: 81, lotSize: 1600, issueSize: '210729600.00',
      })),
    },
    financialStatements: { upsert: statements, listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: valuation },
    promoters: { replacePromoters: vi.fn(async () => []), replaceAcquisitionRanges: vi.fn(async () => []) },
    intermediaries: { replaceForIpo: vi.fn(async () => []) },
    brlmTrackRecord: { upsert: vi.fn(async (r: unknown) => r) },
    peerCompanies: { replaceForIpo: peers },
    financialData: { upsert: vi.fn(async (r: unknown) => r) },
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn(async () => ({})) },
    ipoDetailsWriter: { upsert: details },
  } as unknown as FilingPersisterDeps;
  await persistFilingExtraction('i', extraction(values), { docType: 'RHP', apply: true }, deps);
  const written = (mock: unknown) => (mock as { mock: { calls: unknown[][] } }).mock.calls;
  return {
    details: (written(details)[0]?.[1] ?? {}) as Record<string, unknown>,
    ipos: (written(vi.mocked(upsertIPO))[0]?.[1] ?? {}) as Record<string, unknown>,
    statements: written(statements).map((c) => c[0] as Record<string, unknown>),
    valuation: (written(valuation)[0]?.[0] ?? {}) as Record<string, unknown>,
    peers: written(peers),
  };
}

const BAD = {
  company_email: 'investors@conceptia',
  business_description: 'We make software.',
  total_offer_shares_at_cap: 260160,
  peer_companies: [{ name: 'A', pe: '12.50' }],
  period_figures: [{ fiscalYear: 2026, periodEnd: '2026-03-31', totalAssets: -12.5, netWorth: 24.1 }],
};

describe('filing-persister runs the new-field check before each write (D56)', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => { delete process.env[NEW_FIELD_ENFORCE_FLAG]; });

  it('switch off: every value is written as before', async () => {
    const r = await persist(BAD);
    expect(r.details.companyEmail).toBe('investors@conceptia');
    expect(r.ipos.companyDescription).toBe('We make software.');
    expect(r.valuation.totalSharesAtCap).toBe(260160);
    expect(r.peers).toHaveLength(1);
    expect(r.statements.some((s) => s.totalAssets != null)).toBe(true);
  });

  it('switch on: each refused value is left out and the rest is written', async () => {
    process.env[NEW_FIELD_ENFORCE_FLAG] = 'enforce';
    const r = await persist({ ...BAD, company_phone: '+91 80 4123 4567' });
    expect(r.details).not.toHaveProperty('companyEmail');
    expect(r.details.companyPhone).toBe('+91 80 4123 4567');
    expect(r.ipos.companyDescription).toBeUndefined();
    expect(r.valuation).not.toHaveProperty('totalSharesAtCap');
    expect(r.peers).toHaveLength(0);
    expect(r.statements.some((s) => s.totalAssets != null)).toBe(false);
  });

  it('switch on: a real offer passes every check', async () => {
    process.env[NEW_FIELD_ENFORCE_FLAG] = 'enforce';
    const r = await persist({
      company_email: 'investors@conceptia.com', total_offer_shares_at_cap: 2601600,
      peer_companies: [{ name: 'Infobeans Technologies Limited', pe: '12.50' }],
    });
    expect(r.details.companyEmail).toBe('investors@conceptia.com');
    expect(r.valuation.totalSharesAtCap).toBe(2601600);
    expect(r.peers).toHaveLength(1);
  });
});
