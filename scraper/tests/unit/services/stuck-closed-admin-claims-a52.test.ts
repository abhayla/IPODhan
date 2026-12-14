/**
 * A52: the stuck-closed reconcile claims ONLY status and listingDate as ADMIN. Runs the real upsertIPO with the
 * context list the tool passes and checks what reaches the consolidator as a claim. Before the fix every payload key
 * (issueSize, dates, band, slug...) was a claim and was stamped ADMIN conf 100 (Stanbik Agro, prod, 13 Dec 2026).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const consolidateIPODataMock = vi.fn();

vi.mock('@ipodhan/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ipodhan/shared')>()),
  db: {},
  getRedisClient: () => ({}),
}));
vi.mock('@ipodhan/shared/db/schema', async (importOriginal) => await importOriginal<typeof import('@ipodhan/shared/db/schema')>());
vi.mock('@ipodhan/shared/utils/registrar-matcher', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ipodhan/shared/utils/registrar-matcher')>()),
  resolveRegistrarId: () => null,
}));
vi.mock('@ipodhan/shared/repositories', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ipodhan/shared/repositories')>();
  return {
    ...actual,
    FieldSourcesRepository: vi.fn().mockImplementation(() => ({ bulkTrackFieldUpdates: vi.fn().mockResolvedValue(1) })),
    DataConflictsRepository: vi.fn().mockImplementation(() => ({})),
    RegistrarRepository: vi.fn().mockImplementation(() => ({ findAll: vi.fn().mockResolvedValue([]) })),
  };
});
vi.mock('../../../src/config/feature-flags.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/config/feature-flags.js')>()),
  FEATURE_FLAGS: { ENABLE_DATA_CONSOLIDATION: true, ENABLE_SOURCE_TRACKING: true },
  shouldUseFeature: () => true,
}));
vi.mock('../../../src/services/data-consolidation-service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/services/data-consolidation-service.js')>()),
  DataConsolidationService: vi.fn().mockImplementation(() => ({ consolidateIPOData: consolidateIPODataMock })),
}));

const { upsertIPO } = await import('../../../src/services/data-persister.js');
const { listedClaimContextFields } = await import('../../../src/services/listed-claim-context.js');

const stored = {
  id: 'ipo-1', slug: 'stanbik-agro-ltd', symbol: 'STANBIK', companyName: 'STANBIK AGRO LIMITED', segment: 'SME', offeringType: 'IPO',
  faceValue: 10, listingExchanges: ['BSE'], registrar: null, registrarId: null, status: 'CLOSED', isin: 'INE0000A0001',
  issueSize: '750000000.00', priceRangeMin: 1000, priceRangeMax: 1000, openDate: '2025-12-03', closeDate: '2025-12-16',
} as any;

// The exact record reconcile-stuck-closed.ts toScraped() builds from a stored row.
const record = {
  companyName: 'STANBIK AGRO LIMITED', issueSize: 750000000, openDate: '2025-12-03', closeDate: '2025-12-16',
  listingExchange: 'BSE', segment: 'SME', offeringType: 'IPO', status: 'LISTED', listingDate: '2025-12-19',
  symbol: 'STANBIK', isin: 'INE0000A0001', priceRangeMax: 1000,
} as any;

const repo = () => ({
  findByNormalizedName: vi.fn().mockResolvedValue(null), findBySlug: vi.fn().mockResolvedValue(null),
  findByFuzzyName: vi.fn().mockResolvedValue(null), findByIsin: vi.fn().mockResolvedValue(null),
  findBySymbol: vi.fn().mockResolvedValue(null), findByIdUncached: vi.fn().mockResolvedValue(null),
  create: vi.fn(), update: vi.fn().mockResolvedValue({}),
}) as any;

const BOOKKEEPING = ['lastScrapedAt', 'updatedAt'];

async function claimsFor(contextFields?: string[]) {
  consolidateIPODataMock.mockResolvedValue({ ipoId: 'ipo-1', fieldsProcessed: 0, fieldsUpdated: 0, conflictsDetected: 0,
    conflictsBySeverity: { INFO: 0, WARNING: 0, CRITICAL: 0 }, fieldResults: [], consolidatedData: {}, errors: [], performanceMs: 1 });
  await upsertIPO(repo(), record, 'ADMIN', stored, contextFields);
  const call = consolidateIPODataMock.mock.calls[0][0] as { incomingData: Record<string, unknown>; contextFields?: string[] };
  const ctx = new Set(call.contextFields ?? []);
  return Object.keys(call.incomingData).filter((k) => !ctx.has(k) && !BOOKKEEPING.includes(k) && call.incomingData[k] !== undefined).sort();
}

describe('A52 stuck-closed ADMIN claims', () => {
  beforeEach(() => vi.clearAllMocks());

  it('without the context list the whole stored row is claimed as ADMIN (the defect, including slug)', async () => {
    const claims = await claimsFor(undefined);
    expect(claims).toEqual(expect.arrayContaining(['issueSize', 'openDate', 'closeDate', 'priceRangeMax', 'slug']));
  });

  it('with the tool\'s context list only status and listingDate are claimed', async () => {
    const claims = await claimsFor(listedClaimContextFields(record));
    expect(claims).toEqual(['listingDate', 'status']);
  });

  it('the script passes that list to upsertIPO as ADMIN', () => {
    const src = readFileSync(new URL('../../../scripts/reconcile-stuck-closed.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/upsertIPO\(repo, record, 'ADMIN', pre, listedClaimContextFields\(/);
  });
});
