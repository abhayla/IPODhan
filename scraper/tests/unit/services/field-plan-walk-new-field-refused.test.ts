// D56 (review W7 on PR 2114): when the new-field check refuses a child-row value on the walk, the walk records a
// VALIDATION refusal and takes the next source's value. Real walk and real orchestrator; repositories are stubs.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/services/step-ledger-recorders.js', () => ({ recordDiscoverySteps: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../../src/config/feature-flags.js', () => ({
  FEATURE_FLAGS: {
    ENABLE_SOURCE_TRACKING: false, ENABLE_CONFLICT_DETECTION: false, ENABLE_DATA_CONSOLIDATION: true, ENABLE_CHILD_TABLE_CONSOLIDATION: true,
    SHADOW_MODE: false, DEBUG_DATA_FLOW: false, ENABLE_EARLY_DETECTION: false, SOURCE_TRACKING_PERCENTAGE: 100,
    CONFLICT_DETECTION_PERCENTAGE: 0, CONSOLIDATION_PERCENTAGE: 100, MAX_CONFLICTS_PER_IPO: 50,
    SOURCE_TRACKING_BATCH_SIZE: 100, ENABLED_SCRAPERS: [], ENABLED_IPO_IDS: [],
  },
  shouldUseFeature: () => true,
  getFeatureStatus: vi.fn(),
  validateFeatureFlags: vi.fn(),
}));

import { NEW_FIELD_ENFORCE_FLAG } from '@ipodhan/shared/write-path';
import { walkFieldPlanForIPO, type FieldFetcher, type FieldPlanWalkDeps } from '../../../src/services/field-plan-walk.js';
import { DataConsolidationOrchestrator } from '../../../src/services/data-consolidation-orchestrator.js';

const IPO_ID = '00000000-0000-4000-8000-000000002114';
const CREDITED_RANK_2 = '"state":"SUPPLIED","chosen":{"source":"BSE","rank":2';
const stored = { id: IPO_ID, slug: 'conceptia-technologies', companyName: 'Conceptia Technologies Ltd', offeringType: 'IPO', segment: 'SME', status: 'UPCOMING', listingExchanges: ['NSE', 'BSE'] };

afterEach(() => { delete process.env[NEW_FIELD_ENFORCE_FLAG]; });

async function walk(tableName: string, rowKey: string, fieldName: string, bad: unknown, good: unknown) {
  process.env[NEW_FIELD_ENFORCE_FLAG] = 'enforce';
  const facts = [{ priceRangeMin: '100', priceRangeMax: '105', segment: 'SME', companyName: stored.companyName }];
  const db = { select: () => ({ from: () => ({ leftJoin: () => ({ where: () => ({ limit: async () => facts }) }) }) }) };
  const writeChildRowFields = vi.fn(async () => ({ written: true }));
  const ipoRepository = { db, findById: vi.fn(async () => stored), findByIdUncached: vi.fn(async () => stored), probeChildRow: vi.fn(async () => ({ writable: true })), writeChildRowFields, update: vi.fn(), create: vi.fn() };
  const orchestrator = new DataConsolidationOrchestrator(
    ipoRepository as any, { findByField: vi.fn(async () => null) } as any, {} as any, null, undefined,
    { recordFailure: vi.fn(async () => ({})), markResolved: vi.fn(async () => 0) } as any
  );
  vi.spyOn((orchestrator as any).consolidationService, 'consolidateIPOData').mockImplementation(async (input: any) => ({
    consolidatedData: input.incomingData,
    fieldResults: Object.entries(input.incomingData).map(([field, value]) => ({ fieldName: field, finalValue: value, chosenSource: input.source, updated: true })),
    fieldsProcessed: 1, fieldsUpdated: 1, conflictsDetected: 0,
  }));
  const recorded: unknown[] = [];
  const queue: unknown[] = [{
    id: 'plan-2114', ipoId: IPO_ID, tableName, rowKey, fieldName, rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: null,
    state: 'PENDING', chosenSource: null, chosenRank: null, attempts: 0, claimToken: 'tok', manifestVersion: 2, policyOrigin: 'registry:2', reopenedUnderPolicy: null,
  }];
  const deps = {
    fieldPlanRepository: {
      claimNextDueField: vi.fn(async () => queue.shift() ?? null),
      recordOutcome: vi.fn(async (p: unknown) => { recorded.push(p); return { written: true }; }),
      releaseClaimUnrecorded: vi.fn(async () => ({ released: true })),
      restoreSettledAfterReopen: vi.fn(async () => ({ restored: true })),
    },
    orchestrator,
    sourceFetchers: {
      NSE: vi.fn(async () => ({ outcome: 'SUPPLIED', value: bad })) as FieldFetcher,
      BSE: vi.fn(async () => ({ outcome: 'SUPPLIED', value: good })) as FieldFetcher,
    },
    ipoRepository,
    resolvePolicy: () => ({ ranks: ['NSE', 'BSE'], documentType: undefined, origin: { kind: 'registry', version: 2 }, na: false, incapable: {} }),
    logAdminConflict: vi.fn(async () => undefined),
  } as unknown as FieldPlanWalkDeps;

  await walkFieldPlanForIPO(IPO_ID, deps, { deadlineMs: 1_000_000, now: () => 0 });
  return { recorded: JSON.stringify(recorded), writeChildRowFields };
}

describe('walk: a child-row value the new-field check refuses', () => {
  it('ipo_details: an employee discount above the price is refused and rank 2 is written', async () => {
    const r = await walk('ipo_details', '', 'employee_discount', '500', '5');
    expect(r.recorded).toContain(CREDITED_RANK_2);
    expect(r.writeChildRowFields.mock.calls.map((c: any[]) => c[3])).toEqual([{ employeeDiscount: '5' }]);
  });

  it('financial_statements: negative total assets are refused and rank 2 is written', async () => {
    const r = await walk('financial_statements', '2026:RESTATED', 'total_assets', '-4.5', '4512.30');
    expect(r.recorded).toContain(CREDITED_RANK_2);
    expect(r.writeChildRowFields.mock.calls.map((c: any[]) => c[3])).toEqual([{ totalAssets: '4512.30' }]);
  });

  it('ipo_valuation: a share count below zero is refused', async () => {
    const r = await walk('ipo_valuation', 'PROSPECTUS', 'total_shares_at_cap', -1, 2601600);
    expect(r.recorded).toContain(CREDITED_RANK_2);
  });
});
