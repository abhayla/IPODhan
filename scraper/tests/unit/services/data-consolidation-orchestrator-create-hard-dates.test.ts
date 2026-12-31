/**
 * OD-202: the orchestrator create door keeps open and close date for a CHITTORGARH list row of an issue that
 * already closed, and still drops all three for an issue that has not closed (the #180 create guard).
 * Runs the real consolidatedUpsertIPO with a mocked repository.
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

function build(scraped: Record<string, unknown>) {
  const created: any[] = [];
  const ipoRepository = {
    create: vi.fn(async (data: any) => { created.push(data); return { id: 'created-1' }; }),
    update: vi.fn(),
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

const closedRow = { companyName: 'Acme Corporation Limited', segment: 'MAINBOARD', offeringType: 'IPO', status: 'CLOSED', openDate: '2026-11-20', closeDate: '2026-11-24', listingDate: '2026-11-28' };

describe('orchestrator create door, hard dates (OD-202)', () => {
  it('CHITTORGARH, CLOSED, close in the past: keeps open and close date, drops listing date', async () => {
    const h = build(closedRow);
    await h.orchestrator.consolidatedUpsertIPO(closedRow as any, 'CHITTORGARH', 100, null);
    expect(h.created).toHaveLength(1);
    expect(String(h.created[0].openDate).slice(0, 10)).toBe('2026-11-20');
    expect(String(h.created[0].closeDate).slice(0, 10)).toBe('2026-11-24');
    expect(h.created[0].listingDate).toBeUndefined();
  });

  it('CHITTORGARH, UPCOMING: keeps open and close date from the first read, drops listing date', async () => {
    // IST calendar days from now, so the window never falls into the past.
    const day = (offset: number) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);
    const row = { ...closedRow, status: 'UPCOMING', openDate: day(3), closeDate: day(7), listingDate: day(11) };
    const h = build(row);
    await h.orchestrator.consolidatedUpsertIPO(row as any, 'CHITTORGARH', 100, null);
    expect(h.created).toHaveLength(1);
    expect(String(h.created[0].openDate).slice(0, 10)).toBe(day(3));
    expect(String(h.created[0].closeDate).slice(0, 10)).toBe(day(7));
    expect(h.created[0].listingDate).toBeUndefined();
  });

  it('MONEYCONTROL, CLOSED, close in the past: still dropped (only the Chittorgarh list is trusted)', async () => {
    const h = build(closedRow);
    await h.orchestrator.consolidatedUpsertIPO(closedRow as any, 'MONEYCONTROL', 100, null);
    expect(h.created[0].openDate).toBeUndefined();
  });
});
