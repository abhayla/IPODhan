/**
 * E-W12-refused-provenance: a field the repository refuses inside its own write (write gate, admin hold,
 * identifier held elsewhere) must get no field_sources row and must be reported to the caller.
 * Real orchestrator and real consolidation service; only the repositories are fakes.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../src/services/step-ledger-recorders.js', () => ({
  initStepLedger: vi.fn().mockResolvedValue(undefined),
  recordDiscoverySteps: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../src/config/feature-flags.js', () => ({
  FEATURE_FLAGS: {
    ENABLE_SOURCE_TRACKING: true, ENABLE_CONFLICT_DETECTION: false, ENABLE_DATA_CONSOLIDATION: true,
    SHADOW_MODE: false, DEBUG_DATA_FLOW: false, ENABLE_EARLY_DETECTION: false, SOURCE_TRACKING_PERCENTAGE: 100,
    CONFLICT_DETECTION_PERCENTAGE: 0, CONSOLIDATION_PERCENTAGE: 100, MAX_CONFLICTS_PER_IPO: 50,
    SOURCE_TRACKING_BATCH_SIZE: 100, ENABLED_SCRAPERS: [], ENABLED_IPO_IDS: [],
  },
  shouldUseFeature: () => true,
  getFeatureStatus: vi.fn(),
  validateFeatureFlags: vi.fn(),
}));

import { DataConsolidationOrchestrator } from '../../../src/services/data-consolidation-orchestrator.js';
import { recordDiscoverySteps } from '../../../src/services/step-ledger-recorders.js';

const stored = {
  id: '11111111-1111-4111-8111-111111111111', slug: 'acme-corporation-ltd', companyName: 'Acme Corporation Limited',
  segment: 'MAINBOARD', offeringType: 'IPO', status: 'UPCOMING', listingExchanges: ['NSE'], lotSize: null, faceValue: null,
};
const scraped = { ...stored, lotSize: 100, faceValue: 10 };

function build(update: { dropped: string[]; gateDropped?: string[] } | Error) {
  const tracked: string[] = [];
  const ipoRepository = {
    updateReportingHolds: vi.fn(async () => {
      if (update instanceof Error) throw update;
      return { ipo: stored, gateDropped: [], ...update };
    }),
    update: vi.fn(async () => {
      if (update instanceof Error) throw update;
      return stored;
    }),
    findByIdUncached: vi.fn(async () => stored),
  };
  const fieldSources = {
    findByField: vi.fn(async () => null),
    findByIPOId: vi.fn(async () => []),
    trackFieldUpdate: vi.fn(async (input: { fieldName: string }) => { tracked.push(input.fieldName); }),
  };
  const orchestrator = new DataConsolidationOrchestrator(
    ipoRepository as never, fieldSources, { create: vi.fn(), logConflict: vi.fn() }, null
  );
  const run = () => orchestrator.consolidatedUpsertIPO(scraped as never, 'NSE', 100, stored as never, ['lotSize', 'faceValue']);
  return { run, tracked, ipoRepository };
}

describe('provenance follows what the repository actually wrote', () => {
  it('records both fields when nothing is dropped', async () => {
    const { run, tracked } = build({ dropped: [] });
    const result = await run();
    expect(tracked.sort()).toEqual(['faceValue', 'lotSize']);
    expect(result.refusedGateFields).toBeUndefined();
    expect(result.heldFields).toBeUndefined();
  });

  it('records no source for a field the repository gate refused, and reports it as refused', async () => {
    const { run, tracked } = build({ dropped: ['lotSize'], gateDropped: ['lotSize'] });
    const result = await run();
    expect(tracked).toEqual(['faceValue']);
    expect(result.refusedGateFields).toEqual(['lotSize']);
    expect(result.heldFields).toBeUndefined();
    expect(vi.mocked(recordDiscoverySteps).mock.calls.at(-1)?.[1].fields).not.toContain('lotSize');
  });

  it('records no source for a field an admin hold dropped, and reports it as held', async () => {
    const { run, tracked } = build({ dropped: ['faceValue'] });
    const result = await run();
    expect(tracked).toEqual(['lotSize']);
    expect(result.heldFields).toEqual(['faceValue']);
    expect(result.refusedGateFields).toBeUndefined();
  });

  it('records no source at all when the write itself fails', async () => {
    const { run, tracked } = build(new Error('write refused'));
    const result = await run();
    expect(result.skipped).toBe(true);
    expect(tracked).toEqual([]);
  });
});

describe('provenance names the source of the value that is stored, not one a guard overrode', () => {
  const run = async (row: Record<string, unknown>, incoming: Record<string, unknown>, source = 'NSE') => {
    const tracked: { fieldName: string; value: unknown }[] = [];
    const ipoRepository = {
      updateReportingHolds: vi.fn(async (_id: string, _data: Record<string, unknown>) => ({ dropped: [], gateDropped: [] })),
      findByIdUncached: vi.fn(async () => row),
    };
    const fieldSources = {
      findByField: vi.fn(async () => null), findByIPOId: vi.fn(async () => []),
      trackFieldUpdate: vi.fn(async (input: { fieldName: string; value: unknown }) => { tracked.push(input); }),
    };
    const orchestrator = new DataConsolidationOrchestrator(
      ipoRepository as never, fieldSources, { create: vi.fn(), logConflict: vi.fn(), upsertConflict: vi.fn() } as never, null
    );
    await orchestrator.consolidatedUpsertIPO({ ...row, ...incoming } as never, source as never, 100, row as never, Object.keys(incoming));
    return { tracked: tracked.map((t) => t.fieldName), written: ipoRepository.updateReportingHolds.mock.calls[0][1] };
  };

  it('files no source for offeringType when a stored classification is kept', async () => {
    const { tracked, written } = await run({ ...stored, offeringType: 'RIGHTS' }, { offeringType: 'IPO', lotSize: 100 });
    expect(written.offeringType).toBe('RIGHTS');
    expect(tracked).toEqual(['lotSize']);
  });

  it('files no source for offeringType when the SME guard turns FPO into IPO', async () => {
    const sme = { ...stored, segment: 'SME', offeringType: null };
    const { tracked, written } = await run(sme, { offeringType: 'FPO', lotSize: 100 }, 'CHITTORGARH');
    expect(written.offeringType).toBe('IPO');
    expect(tracked).toEqual(['lotSize']);
  });
});

describe('provenance for a value stored exactly as decided', () => {
  it('still names an exchange that is trusted to say FPO on an SME row', async () => {
    const tracked: string[] = [];
    const sme = { ...stored, segment: 'SME', offeringType: null };
    const orchestrator = new DataConsolidationOrchestrator(
      { updateReportingHolds: vi.fn(async () => ({ dropped: [], gateDropped: [] })), findByIdUncached: vi.fn(async () => sme) } as never,
      {
        findByField: vi.fn(async () => null), findByIPOId: vi.fn(async () => []),
        trackFieldUpdate: vi.fn(async (input: { fieldName: string }) => { tracked.push(input.fieldName); }),
      }, { create: vi.fn(), logConflict: vi.fn(), upsertConflict: vi.fn() } as never, null
    );
    await orchestrator.consolidatedUpsertIPO({ ...sme, offeringType: 'FPO' } as never, 'NSE', 100, sme as never, ['offeringType']);
    expect(tracked).toEqual(['offeringType']);
  });
});
