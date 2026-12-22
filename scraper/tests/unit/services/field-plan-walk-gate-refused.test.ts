// D50: the walk-level half of "a refused value falls to the next source". When the orchestrator reports the
// field in refusedGateFields, the walk records a validation refusal carrying GATE_REFUSED_REASON and asks the next rank.
import { describe, it, expect, vi } from 'vitest';
import {
  walkFieldPlanForIPO,
  GATE_REFUSED_REASON,
  type FieldFetcher,
  type FieldPlanWalkDeps,
} from '../../../src/services/field-plan-walk.js';
import { consolidatedUpsertResultFixture } from '../../helpers/consolidation-result-fixture.js';

const IPO_ID = '00000000-0000-4000-8000-000000000721';

function planRow(over: Record<string, unknown> = {}) {
  return {
    id: 'plan-721',
    ipoId: IPO_ID,
    tableName: 'ipos',
    rowKey: '',
    fieldName: 'lot_size',
    rank1Source: 'CHITTORGARH',
    rank2Source: null,
    rank3Source: null,
    state: 'PENDING' as const,
    chosenSource: null,
    chosenRank: null,
    attempts: 0,
    claimToken: 'tok-721',
    manifestVersion: 2,
    policyOrigin: 'registry:2',
    reopenedUnderPolicy: null,
    ...over,
  };
}

function setup(row: unknown, refused: string[] | undefined, fieldResults: unknown[] = [], held?: string[]) {
  const recorded: any[] = [];
  const restored: any[] = [];
  const logAdminConflict = vi.fn(async () => undefined);
  const orchestrator = {
    consolidatedUpsertIPO: vi.fn(async () =>
      consolidatedUpsertResultFixture({
        ipoId: IPO_ID,
        fieldResults: fieldResults as never,
        ...(refused ? { refusedGateFields: refused } : {}),
        ...(held ? { heldFields: held } : {}),
      })
    ),
    consolidatedUpsertChildRows: vi.fn(),
  };
  const queue = [row];
  const d = {
    fieldPlanRepository: {
      claimNextDueField: vi.fn(async () => queue.shift() ?? null),
      recordOutcome: vi.fn(async (p: any) => {
        recorded.push(p);
        return { written: true };
      }),
      releaseClaimUnrecorded: vi.fn(async () => ({ released: true })),
      restoreSettledAfterReopen: vi.fn(async (p: any) => {
        restored.push(p);
        return { restored: true };
      }),
    } as any,
    orchestrator: orchestrator as any,
    sourceFetchers: {
      CHITTORGARH: vi.fn(async () => ({ outcome: 'SUPPLIED', value: 100, documentType: 'RHP', page: 1 })) as FieldFetcher,
    } as any,
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID, companyName: 'Refused Lot Ltd', symbol: 'RDL', isin: 'INE000A01240',
        offeringType: 'IPO', openDate: '2026-09-25', segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'],
      })),
    } as any,
    resolvePolicy: () => ({
      ranks: ['CHITTORGARH', 'DOC'],
      documentType: undefined,
      origin: { kind: 'registry', version: 2 },
      na: false,
      incapable: {},
    }),
    logAdminConflict,
  } as unknown as FieldPlanWalkDeps;
  return { d, recorded, restored, logAdminConflict, orchestrator };
}

const budget = () => ({ deadlineMs: 1_000_000, now: () => 0 });
describe('a value the write gate refused on the main merge', () => {
  it('is recorded as a refusal with the gate reason, never as supplied, and the next rank is asked', async () => {
    const { d, recorded } = setup(planRow({ rank2Source: 'BSE' }), ['lotSize']);
    const bse = vi.fn(async () => ({ outcome: 'NOT_AVAILABLE_YET' })) as unknown as FieldFetcher;
    (d as any).sourceFetchers.BSE = bse;
    (d as any).resolvePolicy = () => ({ ranks: ['CHITTORGARH', 'BSE'], documentType: undefined, origin: { kind: 'registry', version: 2 }, na: false, incapable: {} });
    await walkFieldPlanForIPO(IPO_ID, d, budget());
    expect(JSON.stringify(recorded)).toContain(`${GATE_REFUSED_REASON}: lotSize`);
    expect(bse).toHaveBeenCalled();
  });
});

describe('a value an admin hold dropped inside the write', () => {
  // An IPO-level lock is not a field protection row, so the walk learns of it only from the write. The row
  // is settled like any held read (§2.4): no plan state, not offered again until the IPO's key changes.
  it('stamps a held read: never SUPPLIED, and not left due for the next wake (OD-99)', async () => {
    const agreed = [{ fieldName: 'lotSize', finalValue: 100, chosenSource: 'CHITTORGARH', hadConflict: false }];
    const { d, recorded } = setup(planRow({}), undefined, agreed, ['lotSize']);
    const recordHeldFieldRead = vi.fn(async () => ({ released: true }));
    (d.fieldPlanRepository as any).recordHeldFieldRead = recordHeldFieldRead;
    const result = await walkFieldPlanForIPO(IPO_ID, d, budget());
    expect(recordHeldFieldRead).toHaveBeenCalledWith({ planRowId: planRow({}).id, claimToken: planRow({}).claimToken });
    expect(recorded).toEqual([]);
    expect(result.droppedWrites.map((w) => w.skipReason)).toEqual(['WRITE_HELD: lotSize']);
  });
});
