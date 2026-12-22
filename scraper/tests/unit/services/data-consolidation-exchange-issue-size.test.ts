/**
 * W7 (row E-rank-order-before-on): the NSE/BSE "issue size" is shares offered x the floor price, not the issue
 * size. With every switch off, the merge step must never store it. It stays recorded as a disagreeing reading,
 * which the fresh/OFS split guard (OD-261) reads. Values: Sagar Defence, production 23 Dec 2026.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataConsolidationService } from '../../../src/services/data-consolidation-service.js';

vi.mock('../../../src/config/feature-flags.js', () => ({
  FEATURE_FLAGS: { ENABLE_SOURCE_TRACKING: true, ENABLE_CONFLICT_DETECTION: true, ENABLE_DATA_CONSOLIDATION: true, SHADOW_MODE: false, DEBUG_DATA_FLOW: false, MAX_CONFLICTS_PER_IPO: 50 },
  shouldUseFeature: () => true,
}));

const EXCHANGE = '19014700000';
const PRINTED = '34092900000';

const conflicts = { logConflict: vi.fn(), upsertConflict: vi.fn(), autoResolveConverged: vi.fn(), findUnresolvedForIPO: vi.fn(async () => []) };
const run = async (source: 'NSE' | 'BSE', stored: string | null, storedSource?: string) => {
  const sources = {
    findByIPOId: vi.fn(async () => (storedSource ? [{ tableName: 'ipos', fieldName: 'issueSize', rowKey: '', source: storedSource, updatedAt: new Date() }] : [])),
    trackFieldUpdate: vi.fn(),
  };
  const out = await new DataConsolidationService(sources as never, conflicts as never).consolidateIPOData({
    ipoId: '11111111-1111-1111-1111-111111111111', tableName: 'ipos', source, segment: 'MAINBOARD',
    incomingData: { issueSize: EXCHANGE }, existingData: { issueSize: stored },
  } as never);
  return { field: out.fieldResults.find((f) => f.fieldName === 'issueSize')!, tracked: sources.trackFieldUpdate };
};

afterEach(() => vi.clearAllMocks());

describe('the exchange issue-size figure is never stored', () => {
  it.each(['NSE', 'BSE'] as const)('%s does not fill a blank', async (source) => {
    const { field, tracked } = await run(source, null);
    expect(field.finalValue ?? null).toBeNull();
    expect(field.rejectedSources?.map((r) => r.source)).toContain(source);
    expect(tracked).not.toHaveBeenCalled();
  });

  // The orchestrator's create path asks with no stored row at all.
  it('does not fill a row that is being created', async () => {
    const out = await new DataConsolidationService({ findByIPO: async () => [], trackFieldUpdate: vi.fn() } as never, conflicts as never).consolidateIPOData({
      ipoId: 'new', tableName: 'ipos', source: 'NSE', incomingData: { issueSize: EXCHANGE },
    } as never);
    const field = out.fieldResults.find((f) => f.fieldName === 'issueSize')!;
    expect(field.finalValue ?? null).toBeNull();
    expect(field.rejectedSources?.map((r) => r.source)).toContain('NSE');
  });

  it('does not replace a value that has no recorded source', async () => {
    expect((await run('NSE', PRINTED)).field.finalValue).toBe(PRINTED);
  });

  it('does not replace the printed figure, and is recorded as a disagreeing reading', async () => {
    const { field } = await run('BSE', PRINTED, 'CHITTORGARH');
    expect(field.finalValue).toBe(PRINTED);
    expect([...conflicts.upsertConflict.mock.calls, ...conflicts.logConflict.mock.calls].length).toBeGreaterThan(0);
  });

  it('does not refresh an exchange figure stored before this fix', async () => {
    expect((await run('NSE', PRINTED, 'NSE')).field.finalValue).toBe(PRINTED);
  });

  // A rights issue has one fixed price, so shares x price is its issue size.
  it('still stores the figure for a rights issue', async () => {
    const out = await new DataConsolidationService({ findByIPO: async () => [], trackFieldUpdate: vi.fn() } as never, conflicts as never).consolidateIPOData({
      ipoId: 'new', tableName: 'ipos', source: 'NSE', incomingData: { issueSize: EXCHANGE, offeringType: 'RIGHTS' },
    } as never);
    expect(out.fieldResults.find((f) => f.fieldName === 'issueSize')!.finalValue).toBe(EXCHANGE);
  });
});
