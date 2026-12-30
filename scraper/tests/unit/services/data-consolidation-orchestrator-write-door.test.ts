/**
 * D50: the orchestrator names the door its write belongs to (web claim = main merge, document claim = documents),
 * and counts a new-IPO create at a count-only door. Real consolidatedUpsertIPO, mocked repository.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/services/step-ledger-recorders.js', () => ({
  recordDiscoverySteps: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../src/config/feature-flags.js', () => ({
  FEATURE_FLAGS: {
    ENABLE_SOURCE_TRACKING: false, ENABLE_CONFLICT_DETECTION: false, ENABLE_DATA_CONSOLIDATION: true,
    SHADOW_MODE: false, DEBUG_DATA_FLOW: false, ENABLE_EARLY_DETECTION: false, SOURCE_TRACKING_PERCENTAGE: 100,
    CONFLICT_DETECTION_PERCENTAGE: 0, CONSOLIDATION_PERCENTAGE: 100, MAX_CONFLICTS_PER_IPO: 50,
    SOURCE_TRACKING_BATCH_SIZE: 100, ENABLED_SCRAPERS: [], ENABLED_IPO_IDS: [],
  },
  shouldUseFeature: () => true,
  getFeatureStatus: vi.fn(),
  validateFeatureFlags: vi.fn(),
}));

import { ENFORCE_FLAG_BY_GROUP, getShadowCounters, resetShadowCounters, withFetchProvenance } from '@ipodhan/shared/write-path';
import { DataConsolidationOrchestrator } from '../../../src/services/data-consolidation-orchestrator.js';

function build(scraped: Record<string, unknown>, existing: unknown = null) {
  const created: any[] = [];
  const ipoRepository = {
    create: vi.fn(async (data: any) => { created.push(data); return { id: 'created-1' }; }),
    updateReportingHolds: vi.fn(async () => ({ dropped: [] as string[], gateDropped: [] as string[] })),
    findByIdUncached: vi.fn(async () => existing),
  };
  const orchestrator: any = new DataConsolidationOrchestrator(
    ipoRepository as any, { findByField: vi.fn(async () => null) } as any, {} as any, null, undefined,
    { recordFailure: vi.fn(async () => ({})), markResolved: vi.fn(async () => 0) }
  );
  const fieldResults = Object.entries(scraped).map(([fieldName, finalValue]) => ({ fieldName, finalValue, chosenSource: 'CHITTORGARH' }));
  vi.spyOn(orchestrator.consolidationService, 'consolidateIPOData').mockResolvedValue({
    ipoId: 'new', fieldResults, fieldsProcessed: fieldResults.length, fieldsUpdated: 0, conflictsDetected: 0, performanceMs: 0,
    consolidatedData: scraped, deferredFailures: [],
  } as any);
  return { orchestrator, ipoRepository, created };
}

const row = { companyName: 'Acme Corporation Limited', segment: 'MAINBOARD', offeringType: 'IPO', status: 'UPCOMING', lotSize: 100 };
const stored = { id: 'ipo-1', slug: 'acme-corporation-ltd', listingExchanges: ['NSE'], ...row };

describe('orchestrator write door by claim (D50)', () => {
  beforeEach(() => resetShadowCounters());

  it.each([
    ['NSE', 'ipo-repository.update:merge'],
    ['DRHP', 'ipo-repository.update:merge-document'],
  ])('an update from %s names %s', async (source, door) => {
    const { orchestrator, ipoRepository } = build(row);
    await orchestrator.consolidatedUpsertIPO(row, source, 100, stored);
    expect(ipoRepository.updateReportingHolds).toHaveBeenCalled();
    expect(ipoRepository.updateReportingHolds.mock.calls[0][2].door).toBe(door);
  });

  it('a create is counted at the count-only create door', async () => {
    const { orchestrator } = build(row);
    await orchestrator.consolidatedUpsertIPO(row, 'NSE', 100, null);
    expect(getShadowCounters()['ipo-repository.create|NSE']).toMatchObject({ writes: 1 });
  });
});

describe('the create door is judged by the field checks', () => {
  it('reads the limits through the repository database for a new IPO', async () => {
    const band = { ...row, priceRangeMin: 120, priceRangeMax: 100 };
    const { orchestrator, ipoRepository } = build(band);
    const execute = vi.fn(async () => ({ rows: [] }));
    (ipoRepository as any).db = { execute };
    await orchestrator.consolidatedUpsertIPO(band, 'NSE', 100, null);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe('main-merge enforce costs only the refused field', () => {
  const claim = { sourceUrl: 'https://www.nseindia.com/x', fetchedAt: new Date('2026-12-22T10:00:00Z') };
  afterEach(() => { delete process.env[ENFORCE_FLAG_BY_GROUP['main-merge']]; });

  it('keeps the refused field out of consolidation (no write, no provenance) and reports it', async () => {
    process.env[ENFORCE_FLAG_BY_GROUP['main-merge']] = 'enforce';
    const { orchestrator, ipoRepository } = build(row);
    const incoming = { ...row, leadManagers: [] as string[] };
    const result = await withFetchProvenance(claim, () => orchestrator.consolidatedUpsertIPO(incoming, 'NSE', 100, stored));
    expect(result.refusedGateFields).toEqual(['leadManagers']);
    expect(orchestrator.consolidationService.consolidateIPOData.mock.calls[0][0].incomingData).not.toHaveProperty('leadManagers');
    expect(ipoRepository.updateReportingHolds).toHaveBeenCalled();
  });

  it('changes nothing in shadow', async () => {
    const { orchestrator } = build(row);
    const incoming = { ...row, leadManagers: [] as string[] };
    const result = await withFetchProvenance(claim, () => orchestrator.consolidatedUpsertIPO(incoming, 'NSE', 100, stored));
    expect(result.refusedGateFields).toBeUndefined();
  });
});
