/**
 * D56: a value the new-field switch refuses is reported as a refusal, so the walk can ask the next source.
 * Real consolidatedUpsertIPO / consolidatedUpsertChildRows, mocked repository and consolidation.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/services/step-ledger-recorders.js', () => ({
  recordDiscoverySteps: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../src/config/feature-flags.js', () => ({
  FEATURE_FLAGS: {
    ENABLE_SOURCE_TRACKING: false, ENABLE_CONFLICT_DETECTION: false, ENABLE_DATA_CONSOLIDATION: true,
    ENABLE_CHILD_TABLE_CONSOLIDATION: true, SHADOW_MODE: false, DEBUG_DATA_FLOW: false, ENABLE_EARLY_DETECTION: false,
    SOURCE_TRACKING_PERCENTAGE: 100, CONFLICT_DETECTION_PERCENTAGE: 0, CONSOLIDATION_PERCENTAGE: 100,
    MAX_CONFLICTS_PER_IPO: 50, SOURCE_TRACKING_BATCH_SIZE: 100, ENABLED_SCRAPERS: [], ENABLED_IPO_IDS: [],
  },
  shouldUseFeature: () => true,
  getFeatureStatus: vi.fn(),
  validateFeatureFlags: vi.fn(),
}));

import { NEW_FIELD_ENFORCE_FLAG } from '@ipodhan/shared/write-path';
import { DataConsolidationOrchestrator } from '../../../src/services/data-consolidation-orchestrator.js';

const BAD_TEXT = 'Too short.';
const row = { companyName: 'Acme Corporation Limited', segment: 'MAINBOARD', offeringType: 'IPO', status: 'UPCOMING', lotSize: 100 };
const stored = { id: 'ipo-1', slug: 'acme-corporation-ltd', listingExchanges: ['NSE'], ...row };

function build() {
  const ipoRepository = {
    updateReportingHolds: vi.fn(async () => ({ dropped: [] as string[], gateDropped: [] as string[] })),
    findByIdUncached: vi.fn(async () => stored),
    probeChildRow: vi.fn(async () => ({ writable: true })),
    writeChildRowFields: vi.fn(async () => ({ written: true })),
  };
  const orchestrator: any = new DataConsolidationOrchestrator(
    ipoRepository as any, { findByField: vi.fn(async () => null) } as any, {} as any, null, undefined,
    { recordFailure: vi.fn(async () => ({})), markResolved: vi.fn(async () => 0) }
  );
  const consolidate = vi.spyOn(orchestrator.consolidationService, 'consolidateIPOData').mockImplementation(async (input: any) => ({
    ipoId: 'ipo-1', fieldResults: [], fieldsProcessed: 0, fieldsUpdated: 0, conflictsDetected: 0, performanceMs: 0,
    consolidatedData: { ...input.incomingData }, deferredFailures: [],
  }) as any);
  return { orchestrator, ipoRepository, consolidate };
}

afterEach(() => { delete process.env[NEW_FIELD_ENFORCE_FLAG]; });

describe('new-field refusal on the ipos path', () => {
  const run = (o: any) => o.consolidatedUpsertIPO({ ...row, companyDescription: BAD_TEXT }, 'NSE', 100, stored);

  it('switch on: the refused field is reported and never consolidated', async () => {
    process.env[NEW_FIELD_ENFORCE_FLAG] = 'enforce';
    const { orchestrator, consolidate } = build();
    const result = await run(orchestrator);
    expect(result.refusedGateFields).toEqual(['companyDescription']);
    expect(consolidate.mock.calls[0][0].incomingData).not.toHaveProperty('companyDescription');
  });

  it('switch off: nothing is refused', async () => {
    const { orchestrator, consolidate } = build();
    const result = await run(orchestrator);
    expect(result.refusedGateFields).toBeUndefined();
    expect(consolidate.mock.calls[0][0].incomingData).toHaveProperty('companyDescription', BAD_TEXT);
  });
});

describe('new-field refusal on the ipo_details child path', () => {
  const run = (o: any, data: Record<string, unknown>) =>
    o.consolidatedUpsertChildRows('ipo-1', 'ipo_details', [{ rowKey: '', data }], 'NSE', undefined, undefined, { writeRow: true });

  it('switch on: the row names the refused field and it is not written', async () => {
    process.env[NEW_FIELD_ENFORCE_FLAG] = 'enforce';
    const { orchestrator, ipoRepository } = build();
    const result = await run(orchestrator, { companyEmail: 'not-an-email' });
    expect(result.rows[0].refusedGateFields).toEqual(['companyEmail']);
    expect(result.rows[0].rowWrite.written).toBe(false);
    expect(ipoRepository.writeChildRowFields).not.toHaveBeenCalled();
  });

  it('switch off: the value is written and nothing is reported refused', async () => {
    const { orchestrator, ipoRepository } = build();
    const result = await run(orchestrator, { companyEmail: 'not-an-email' });
    expect(result.rows[0].refusedGateFields).toBeUndefined();
    expect(ipoRepository.writeChildRowFields).toHaveBeenCalled();
  });
});
