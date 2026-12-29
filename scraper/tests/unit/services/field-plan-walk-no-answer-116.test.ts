// implements: requirement 1.16 "An IPO with all its values is recorded as completed" (E-closed-job-timeout-lower-close)
// While a better source has not answered, a lower source may show its value but may not CLOSE the field.
import { describe, it, expect, vi } from 'vitest';
import { walkFieldPlanForIPO, type FieldFetcher, type FieldPlanWalkDeps } from '../../../src/services/field-plan-walk.js';
import { heldRowClose } from '../../../src/scheduler/closed-ipo-plan-settlement.js';
import { OUTCOME_CODE } from '../../../src/services/consolidation-outcome-codes.js';
import { consolidatedUpsertResultFixture, fieldResult } from '../../helpers/consolidation-result-fixture.js';

const IPO_ID = '00000000-0000-4000-8000-000000116100';
type Answer = Awaited<ReturnType<FieldFetcher>>;
const supplied = (value: unknown): Answer => ({ outcome: 'SUPPLIED', value }) as Answer;
const timeout = async (): Promise<Answer> => {
  throw new Error('ETIMEDOUT');
};
const unflagged = { outcome: 'CHECK_FAILED', reason: 'HTTP 503' } as Answer;

async function walk(opts: {
  answers: Record<string, Answer | (() => Promise<Answer>)>;
  write?: 'accepted' | 'lost' | 'refused' | 'empty' | 'skipped';
}) {
  const recorded: any[] = [];
  const ranks = Object.keys(opts.answers);
  const queue = [
    {
      id: 'plan-116', ipoId: IPO_ID, tableName: 'ipos', rowKey: '', fieldName: 'face_value',
      rank1Source: ranks[0], rank2Source: ranks[1], rank3Source: null, state: 'PENDING', chosenSource: null,
      chosenRank: null, attempts: 0, cause: null, claimToken: 'tok', manifestVersion: 2, policyOrigin: 'registry:2',
      reopenedUnderPolicy: null,
    },
  ];
  const upsert = vi.fn(async (scraped: any, source: any) => {
    if (opts.write === 'skipped') return { skipped: true, skipReason: 'CONSOLIDATION_DISABLED' } as any;
    const results = {
      accepted: [fieldResult('faceValue', scraped.faceValue, source)],
      lost: [fieldResult('faceValue', 2, 'ADMIN', { rejectedSources: [{ source, value: scraped.faceValue, reason: OUTCOME_CODE.DEFAULT_KEEP_EXISTING }] })],
      empty: [],
      refused: [fieldResult('faceValue', null, source, { rejectedSources: [{ source, value: scraped.faceValue, reason: 'VALIDATION_RULE_FAILED:face_value_equity_enum' }] })],
    }[opts.write ?? 'accepted'];
    return consolidatedUpsertResultFixture({ ipoId: IPO_ID, fieldResults: results });
  });
  const deps = {
    fieldPlanRepository: {
      claimNextDueField: vi.fn(async () => queue.shift() ?? null),
      recordOutcome: vi.fn(async (p: any) => {
        recorded.push(p);
        return { written: true };
      }),
      releaseClaimUnrecorded: vi.fn(async () => ({ released: true })),
    },
    orchestrator: { consolidatedUpsertIPO: upsert, consolidatedUpsertChildRows: vi.fn() },
    sourceFetchers: Object.fromEntries(
      Object.entries(opts.answers).map(([src, a]) => [src, vi.fn(async () => (typeof a === 'function' ? a() : a))])
    ),
    ipoRepository: {
      findById: vi.fn(async () => ({
        id: IPO_ID, companyName: 'Slow First Source Ltd', symbol: 'SFS', isin: 'INE000A01116', offeringType: 'IPO',
        openDate: '2026-12-20', closeDate: '2026-12-24', segment: 'MAINBOARD', listingExchanges: ['NSE', 'BSE'],
      })),
    },
    resolvePolicy: () => ({ ranks, documentType: undefined, origin: { kind: 'registry', version: 2 }, na: false, incapable: {} }),
  } as unknown as FieldPlanWalkDeps;
  await walkFieldPlanForIPO(IPO_ID, deps, { deadlineMs: 1_000_000, now: () => 0 });
  expect(recorded).toHaveLength(1);
  return { r: recorded[0], upsert };
}

const closesFromRank2 = (r: any) =>
  heldRowClose(
    { state: r.state, reasonCode: r.reasonCode ?? null, cause: r.cause, ranks: ['NSE', 'BSE'], answers: r.answers },
    { present: true, source: 'BSE' }
  );

describe('requirement 1.16: a silent first source keeps the row open whatever the lower source did', () => {
  it.each([
    ['its value is written', 'accepted'],
    ['its value loses on priority', 'lost'],
    ['its write returns no field result', 'empty'],
  ] as const)('%s', async (_name, write) => {
    for (const first of [timeout, unflagged]) {
      const { r, upsert } = await walk({ answers: { NSE: first, BSE: supplied(10) }, write });
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(r.state).toBe('CHECK_FAILED');
      expect(r.reasonCode).toBe('SOURCE_UNREACHABLE');
      expect(r.cause).toMatch(/rank1:NSE:(THROWN|CHECK_FAILED)/);
      expect(r.cause).toContain('[no-answer]');
      // Charged and due next slot, never parked under a gap key. A written value keeps its source, so
      // the page still names where the shown value came from.
      expect(r.gapKey).toBeUndefined();
      if (write === 'accepted') expect(r).toMatchObject({ chosen: { source: 'BSE', rank: 2 }, chosenShown: true });
      else expect(r.chosen).toBeUndefined();
      expect(closesFromRank2(r)).toBeNull();
    }
  });

  it('its write is refused structurally: the writer gap key is kept, so a fixed writer is asked again', async () => {
    for (const first of [timeout, unflagged]) {
      const { r } = await walk({ answers: { NSE: first, BSE: supplied(10) }, write: 'skipped' });
      // A gap row is not charged one of the 5 attempts and is offered again when the writer's key changes;
      // that ask reads every rank, the silent first source included.
      expect(r.gapKey).toEqual(expect.any(String));
      expect(r).toMatchObject({ state: 'CHECK_FAILED', reasonCode: 'COVERAGE_GAP' });
      expect(r.cause).toContain(':WRITE_REFUSED:CONSOLIDATION_DISABLED');
      expect(r.cause).toMatch(/rank1:NSE:(THROWN|CHECK_FAILED)/);
      // No slot can ask a parked row, so it must not make the closed-IPO job pick the IPO each night.
      expect(r.cause).not.toContain('[no-answer]');
      expect(r.chosen).toBeUndefined();
      expect(closesFromRank2(r)).toBeNull();
    }
  });

  it('every supplied value refused: the silent first source is still marked to be asked again', async () => {
    const { r } = await walk({ answers: { NSE: timeout, BSE: supplied(3) }, write: 'refused' });
    expect(r.state).toBe('CHECK_FAILED');
    expect(r.cause).toContain('[no-answer]');
    expect(r.gapKey).toBeUndefined();
  });

  it('a lower rank that is not published yet keeps the silent first source on the cause', async () => {
    const { r } = await walk({ answers: { NSE: timeout, BSE: { outcome: 'NOT_AVAILABLE_YET' } as Answer } });
    expect(r.state).toBe('NOT_AVAILABLE_YET');
    expect(r.cause).toContain('rank1:NSE:THROWN:ETIMEDOUT');
  });

  it('every ranked source silent: the row is marked so the closed-IPO job asks it again', async () => {
    const { r } = await walk({ answers: { NSE: timeout, BSE: timeout } });
    expect(r.state).toBe('CHECK_FAILED');
    expect(r.cause).toContain('[no-answer]');
  });

  it.each([
    ['prints nothing', { outcome: 'NOT_PRINTED' } as Answer],
    ['cannot answer for a structural reason', { outcome: 'CHECK_FAILED', reason: 'no mapping', gap: 'NO_MAPPING' } as Answer],
    ['has a definitive check failure', { outcome: 'CHECK_FAILED', reason: 'not in the page', transient: false } as Answer],
  ])('a first source that %s has answered: the lower value closes the field', async (_name, first) => {
    const { r } = await walk({ answers: { NSE: first, BSE: supplied(10) } });
    expect(r).toMatchObject({ state: 'SUPPLIED', chosen: { source: 'BSE', rank: 2 } });
  });

  it('a silent LOWER source never holds open a field the first source filled', async () => {
    const { r } = await walk({ answers: { NSE: supplied(10), BSE: timeout } });
    expect(r).toMatchObject({ state: 'SUPPLIED', chosen: { source: 'NSE', rank: 1 } });
  });
});
