/**
 * E-A36b, test (c): the orchestrator create door records the refusals `consolidateIPOData` held for an IPO
 * with no row yet, AFTER the create and with the created id, and never records them when the create fails.
 */
import { describe, it, expect, vi } from 'vitest';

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

import { DataConsolidationOrchestrator } from '../../../src/services/data-consolidation-orchestrator.js';

const HELD = {
  tableName: 'ipos', fieldName: 'faceValue', rowKey: '', documentId: null, documentSha256: null,
  ruleId: 'face_value_equity_enum', rankAttempted: 'NSE', extractedValue: '3', cause: 'face value 3 is not in {1,2,5,10}',
};

function build(createImpl: () => Promise<{ id: string }>) {
  const order: string[] = [];
  const ipoRepository = {
    create: vi.fn(async () => { order.push('create'); return createImpl(); }),
    update: vi.fn(),
  };
  const recordFailure = vi.fn(async () => { order.push('recordFailure'); return {}; });
  const orchestrator: any = new DataConsolidationOrchestrator(
    ipoRepository as any, { findByField: vi.fn(async () => null) } as any, {} as any, null, undefined,
    { recordFailure, markResolved: vi.fn(async () => 0) }
  );
  vi.spyOn(orchestrator.consolidationService, 'consolidateIPOData').mockResolvedValue({
    ipoId: 'new', fieldResults: [], fieldsProcessed: 0, fieldsUpdated: 0, conflictsDetected: 0, performanceMs: 0,
    consolidatedData: { companyName: 'Acme Corporation Limited' },
    deferredFailures: [HELD],
  } as any);
  return { orchestrator, ipoRepository, recordFailure, order };
}

const SCRAPED = { companyName: 'Acme Corporation Limited', segment: 'MAINBOARD', offeringType: 'IPO', openDate: '2026-12-20', closeDate: '2026-12-22' };

describe('orchestrator create door records the held refusals (E-A36b)', () => {
  it('records each held refusal once, after the create, with the created row id', async () => {
    const h = build(async () => ({ id: 'created-1' }));
    await h.orchestrator.consolidatedUpsertIPO(SCRAPED as any, 'NSE', 100, null);
    expect(h.ipoRepository.create).toHaveBeenCalledTimes(1);
    expect(h.recordFailure).toHaveBeenCalledTimes(1);
    expect(h.recordFailure).toHaveBeenCalledWith({ ipoId: 'created-1', ...HELD });
    expect(h.order).toEqual(['create', 'recordFailure']);
  });

  it('records nothing when the create throws (the caller reports the create error)', async () => {
    const h = build(async () => { throw new Error('create failed'); });
    const outcome = await h.orchestrator.consolidatedUpsertIPO(SCRAPED as any, 'NSE', 100, null);
    expect(h.recordFailure).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ skipped: true, skipReason: 'ERROR: create failed' });
    expect(h.ipoRepository.create).toHaveBeenCalledTimes(1);
  });
});
