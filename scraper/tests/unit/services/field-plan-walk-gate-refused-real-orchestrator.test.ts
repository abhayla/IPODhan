// D50 (PR 2027 review B1): a walk write claims exactly ONE field. When the enforced main merge refuses it, nothing
// is left to write: no consolidation, no provenance, no row write, and the walk records a refusal and asks the
// next source. Real walk and real orchestrator; the consolidation service and repositories are stubs.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/services/step-ledger-recorders.js', () => ({ recordDiscoverySteps: vi.fn().mockResolvedValue(undefined) }));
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

import { ENFORCE_FLAG_BY_GROUP } from '@ipodhan/shared/write-path';
import { walkFieldPlanForIPO, GATE_REFUSED_REASON, type FieldFetcher, type FieldPlanWalkDeps } from '../../../src/services/field-plan-walk.js';
import { DataConsolidationOrchestrator } from '../../../src/services/data-consolidation-orchestrator.js';

const IPO_ID = '00000000-0000-4000-8000-000000002027';
const stored = {
  id: IPO_ID, slug: 'refused-list-ltd', companyName: 'Refused List Ltd', symbol: 'RLL', offeringType: 'IPO', openDate: '2026-12-25',
  segment: 'MAINBOARD', status: 'UPCOMING', listingExchanges: ['NSE', 'BSE'], leadManagers: ['Axis Capital Limited'],
};

afterEach(() => { delete process.env[ENFORCE_FLAG_BY_GROUP['main-merge']]; });

describe('walk + real orchestrator: the one claimed field is refused', () => {
  it('writes nothing, records the gate refusal and asks the next source', async () => {
    process.env[ENFORCE_FLAG_BY_GROUP['main-merge']] = 'enforce';
    const ipoRepository = { findById: vi.fn(async () => stored), findByIdUncached: vi.fn(async () => stored), update: vi.fn(), create: vi.fn() };
    const orchestrator = new DataConsolidationOrchestrator(
      ipoRepository as any, { findByField: vi.fn(async () => null) } as any, {} as any, null, undefined,
      { recordFailure: vi.fn(async () => ({})), markResolved: vi.fn(async () => 0) } as any
    );
    const consolidate = vi.spyOn((orchestrator as any).consolidationService, 'consolidateIPOData');
    const recorded: unknown[] = [];
    const queue: unknown[] = [{
      id: 'plan-2027', ipoId: IPO_ID, tableName: 'ipos', rowKey: '', fieldName: 'lead_managers', rank1Source: 'CHITTORGARH', rank2Source: 'BSE',
      rank3Source: null, state: 'PENDING', chosenSource: null, chosenRank: null, attempts: 0, claimToken: 'tok', manifestVersion: 2,
      policyOrigin: 'registry:2', reopenedUnderPolicy: null,
    }];
    const bse = vi.fn(async () => ({ outcome: 'NOT_AVAILABLE_YET' }));
    const deps = {
      fieldPlanRepository: {
        claimNextDueField: vi.fn(async () => queue.shift() ?? null),
        recordOutcome: vi.fn(async (p: unknown) => { recorded.push(p); return { written: true }; }),
        releaseClaimUnrecorded: vi.fn(async () => ({ released: true })),
        restoreSettledAfterReopen: vi.fn(async () => ({ restored: true })),
      },
      orchestrator,
      sourceFetchers: { CHITTORGARH: vi.fn(async () => ({ outcome: 'SUPPLIED', value: [] })) as FieldFetcher, BSE: bse as unknown as FieldFetcher },
      ipoRepository,
      resolvePolicy: () => ({ ranks: ['CHITTORGARH', 'BSE'], documentType: undefined, origin: { kind: 'registry', version: 2 }, na: false, incapable: {} }),
      logAdminConflict: vi.fn(async () => undefined),
    } as unknown as FieldPlanWalkDeps;

    await walkFieldPlanForIPO(IPO_ID, deps, { deadlineMs: 1_000_000, now: () => 0 });

    expect(consolidate).not.toHaveBeenCalled();
    expect(ipoRepository.update).not.toHaveBeenCalled();
    expect(JSON.stringify(recorded)).toContain(`${GATE_REFUSED_REASON}: leadManagers`);
    expect(bse).toHaveBeenCalled();
  });

  it('a lead manager list holding a non-name is a failed check: nothing is written and the next source is asked', async () => {
    const ipoRepository = { findById: vi.fn(async () => stored), findByIdUncached: vi.fn(async () => stored), update: vi.fn(), create: vi.fn() };
    const orchestrator = new DataConsolidationOrchestrator(
      ipoRepository as any, { findByField: vi.fn(async () => null) } as any, {} as any, null, undefined,
      { recordFailure: vi.fn(async () => ({})), markResolved: vi.fn(async () => 0) } as any
    );
    const consolidate = vi.spyOn((orchestrator as any).consolidationService, 'consolidateIPOData');
    const recorded: unknown[] = [];
    const queue: unknown[] = [{
      id: 'plan-2027', ipoId: IPO_ID, tableName: 'ipos', rowKey: '', fieldName: 'lead_managers', rank1Source: 'CHITTORGARH', rank2Source: 'BSE',
      rank3Source: null, state: 'PENDING', chosenSource: null, chosenRank: null, attempts: 0, claimToken: 'tok', manifestVersion: 2,
      policyOrigin: 'registry:2', reopenedUnderPolicy: null,
    }];
    const bse = vi.fn(async () => ({ outcome: 'NOT_AVAILABLE_YET' }));
    const deps = {
      fieldPlanRepository: {
        claimNextDueField: vi.fn(async () => queue.shift() ?? null),
        recordOutcome: vi.fn(async (p: unknown) => { recorded.push(p); return { written: true }; }),
        releaseClaimUnrecorded: vi.fn(async () => ({ released: true })),
        restoreSettledAfterReopen: vi.fn(async () => ({ restored: true })),
      },
      orchestrator,
      sourceFetchers: { CHITTORGARH: vi.fn(async () => ({ outcome: 'SUPPLIED', value: ['Good Capital Limited', 'and'] })) as FieldFetcher, BSE: bse as unknown as FieldFetcher },
      ipoRepository,
      resolvePolicy: () => ({ ranks: ['CHITTORGARH', 'BSE'], documentType: undefined, origin: { kind: 'registry', version: 2 }, na: false, incapable: {} }),
      logAdminConflict: vi.fn(async () => undefined),
    } as unknown as FieldPlanWalkDeps;

    await walkFieldPlanForIPO(IPO_ID, deps, { deadlineMs: 1_000_000, now: () => 0 });

    expect(consolidate).not.toHaveBeenCalled();
    expect(ipoRepository.update).not.toHaveBeenCalled();
    // The higher source's list never reached the orchestrator: the walk moved on to the next rank.
    expect(recorded).toHaveLength(1);
    expect(bse).toHaveBeenCalled();
  });
});
