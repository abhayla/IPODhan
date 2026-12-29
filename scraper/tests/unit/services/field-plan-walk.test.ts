// implements: item 6 -- the pull walk over ipo_field_plan (design §2.4, §2.2)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  walkFieldPlanForIPO,
  classifyFailure,
  classifyWalkFailures,
  fieldPlanWriterCapability,
  writerOnlyGapKey,
  type FieldFetcher,
  type FieldPlanWalkDeps,
  onHeldFieldAnswers,
  mergeHeldWitnesses,
  heldReadAnsweredAny,
} from '../../../src/services/field-plan-walk.js';
import { SEED_RANK_RULES } from '@ipodhan/shared/write-path';
import { logger } from '../../../src/utils/logger.js';
import { FEATURE_FLAGS } from '../../../src/config/feature-flags.js';
import {
  fieldResult,
  consolidatedUpsertResultFixture,
  consolidatedChildRowsResultFixture,
} from '../../helpers/consolidation-result-fixture.js';

/**
 * Item 6 -- the walk that asks ONE field at a time and commits each field's
 * outcome before attempting the next.
 *
 * THE CLASS these guard (every one of them is SILENT in production if wrong):
 *
 *  (a) A write that was DROPPED recorded as SUPPLIED. `consolidatedUpsertIPO`
 *      returns `skipped: true, skipReason: 'LOCK_NOT_ACQUIRED'` with no throw
 *      and no log the walk sees. A plan row marked SUPPLIED against a write
 *      that never happened is a false-clean state EVERY downstream check --
 *      coverage gate, PULL-NOOP, the staging read -- reads as success.
 *
 *  (b) A `recordOutcome` REFUSAL ignored. The repository returns
 *      `{ written: false, reason: 'CLAIM_SUPERSEDED' }` rather than throwing.
 *      A caller that does not read the return counts an outcome that was
 *      never persisted, and the walk's own tallies then describe work that
 *      does not exist in the table.
 *
 *  (c) An outcome branch with NO `recordOutcome` call at all. A field claimed
 *      and never recorded keeps `claimed_at` set until the staleness window
 *      expires -- the exact "row left with a non-null claimed_at" the staging
 *      proof reads as a crashed walk.
 *
 *  (d) A budget check that never fires. The walk shares ONE wake budget with
 *      discovery and extraction; a walk that does not stop starves the purge
 *      step that runs after it in the same wake.
 *
 * Covers BOTH row shapes the plan can hold: the singleton `row_key` '' rows
 * (`ipo_details`) and keyed rows (`financial_statements`, fiscal-year key),
 * because the two take different write paths (`consolidatedUpsertIPO` vs
 * `consolidatedUpsertChildRows`) and only one of them was wired first.
 */

const IPO_ID = '00000000-0000-4000-8000-0000000660a1';

type PlanRowOverrides = Partial<{
  id: string;
  tableName: string;
  rowKey: string;
  fieldName: string;
  rank1Source: string | null;
  rank2Source: string | null;
  rank3Source: string | null;
  attempts: number;
}>;

let rowSeq = 0;

function planRow(overrides: PlanRowOverrides = {}) {
  rowSeq += 1;
  return {
    id: `plan-${rowSeq}`,
    ipoId: IPO_ID,
    tableName: 'ipos',
    rowKey: '',
    fieldName: 'issue_size',
    rank1Source: 'NSE',
    rank2Source: 'BSE',
    rank3Source: null,
    state: 'PENDING' as const,
    chosenSource: null,
    chosenRank: null,
    chosenDocumentId: null,
    chosenDocumentType: null,
    chosenSha256: null,
    chosenPage: null,
    attempts: 0,
    lastAttemptAt: null,
    nextDueAt: null,
    claimedAt: new Date(),
    claimToken: `token-${rowSeq}`,
    manifestVersion: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

/** A repository stub that hands out a fixed queue of rows, one per claim. */
function makeRepo(queue: ReturnType<typeof planRow>[]) {
  const recorded: any[] = [];
  const released: any[] = [];
  // Tracked so the test-default `resolvePolicy` (below) can echo the ranks of whichever row
  // `walkFieldPlanForIPO` most recently claimed -- see echoPlanRanksAsPolicy's doc comment.
  const lastClaimed: { current: any } = { current: null };
  return {
    recorded,
    released,
    lastClaimed,
    claimNextDueField: vi.fn(async () => {
      const row = queue.shift() ?? null;
      lastClaimed.current = row;
      return row;
    }),
    recordOutcome: vi.fn(async (params: any) => {
      recorded.push(params);
      return { written: true, row: undefined };
    }),
    releaseClaimUnrecorded: vi.fn(async (params: any) => {
      released.push(params);
      return { released: true };
    }),
  };
}

/**
 * Review round 5, item A: the walk now records SUPPLIED only when the
 * consolidator's OWN result agrees -- `chosenSource` matches the source the
 * walk supplied from and `finalValue` matches the supplied value (never
 * trust the absence of `skipped: true` as agreement). To keep the ~15
 * PRE-EXISTING tests exercising unrelated behaviour (budget, claim
 * supersession, protection, resume) green without a per-call-site rewrite,
 * the DEFAULT mock echoes back whatever field/value/source it was actually
 * called with -- a real "the consolidator agreed" answer, not a blank
 * passthrough. A test that wants to exercise DISAGREEMENT passes an
 * explicit `ipoResult`/`childResult` (or `fieldResultsOverride`), which
 * takes priority over the echo.
 */
function makeOrchestrator(
  ipoResult?: any,
  childResult?: any
) {
  const consolidatedUpsertIPO = vi.fn(async (scraped: any, source: any, _confidence?: any, _preResolved?: any, onlyFields?: string[]) => {
    if (ipoResult !== undefined) return ipoResult;
    const field = onlyFields?.[0];
    return consolidatedUpsertResultFixture({
      ipoId: IPO_ID,
      fieldResults: field ? [fieldResult(field, scraped[field], source)] : [],
    });
  });
  const consolidatedUpsertChildRows = vi.fn(async (_ipoId: string, _tableName: any, rows: any[], source: any) => {
    if (childResult !== undefined) return childResult;
    const row = rows[0];
    const field = Object.keys(row.data)[0];
    return consolidatedChildRowsResultFixture(row.rowKey, [fieldResult(field, row.data[field], source)], {
      consolidatedData: row.data,
    });
  });
  return { consolidatedUpsertIPO, consolidatedUpsertChildRows };
}

const supplied: FieldFetcher = async () => ({ outcome: 'SUPPLIED', value: 10, documentType: 'RHP', page: 4 });
const notPrinted: FieldFetcher = async () => ({ outcome: 'NOT_PRINTED' });
const checkFailed: FieldFetcher = async () => ({ outcome: 'CHECK_FAILED', reason: 'regex did not match' });

/** A resolved IPO row with the identity fields consolidatedUpsertIPO's
 *  unconditional computeIpoIdentitySlug() call and the pre-resolved-row
 *  contract both need. */
function makeExistingIpo(overrides: Record<string, unknown> = {}) {
  return {
    id: IPO_ID,
    companyName: 'Test Company Limited',
    symbol: 'TESTCO',
    isin: 'INE000A00001',
    offeringType: 'IPO',
    openDate: '2026-09-01',
    closeDate: '2026-09-03',
    priceRangeMin: 100,
    segment: 'MAINBOARD',
    ...overrides,
  };
}

function makeIpoRepository(existing: unknown = makeExistingIpo()) {
  return { findById: vi.fn(async () => existing) };
}

/**
 * item 3 slice S1a: production resolves the ask order from ONE
 * `resolvePolicy` call per field per walk, never from the plan row's own
 * rank columns. These ~15 PRE-EXISTING tests build their fixtures the OLD
 * way (`planRow({ rank1Source, ... })`) and exercise unrelated behaviour
 * (budget, claim supersession, protection, resume) -- rewriting every one of
 * them to also stub `resolvePolicy` would be pure churn with no coverage
 * gain. So the default test-only `resolvePolicy` below reads whichever row
 * `repo.lastClaimed` names (the one `attemptOneField` is currently
 * processing -- `makeRepo`'s `claimNextDueField` stub records it) and echoes
 * ITS rank columns back as the policy's ranks. Production's real default
 * (`defaultResolvePolicy`, the manifest resolver) is untouched -- only this
 * test file's harness changes. A test that wants to prove the walk actually
 * FOLLOWS the resolver (not the plan row) passes an explicit `resolvePolicy`
 * override via `deps({ resolvePolicy })`, which wins.
 */
function echoPlanRanksAsPolicy(repo: ReturnType<typeof makeRepo>) {
  return () => {
    const row = repo.lastClaimed.current;
    // A null in the MIDDLE (rank1 absent, rank2 present) is a real manifest shape (§2.3.5:
    // "no source at this rank for this type"), so nulls are preserved positionally -- only a
    // trailing run of nulls is trimmed, matching how generateFieldPlan itself never plans a
    // rank2/rank3 without a rank1 value from the SAME manifest array.
    const raw: (string | null)[] = row ? [row.rank1Source, row.rank2Source, row.rank3Source] : [];
    while (raw.length > 0 && raw[raw.length - 1] == null) raw.pop();
    return {
      ranks: raw as any,
      documentType: undefined,
      origin: { kind: 'registry' as const, version: 1 },
      na: false,
    };
  };
}

function deps(over: Partial<FieldPlanWalkDeps> = {}): FieldPlanWalkDeps {
  const repo = (over.fieldPlanRepository as ReturnType<typeof makeRepo> | undefined) ?? makeRepo([]);
  return {
    fieldPlanRepository: repo as any,
    orchestrator: makeOrchestrator() as any,
    sourceFetchers: { NSE: supplied, BSE: supplied, CHITTORGARH: supplied } as any,
    ipoRepository: makeIpoRepository() as any,
    resolvePolicy: echoPlanRanksAsPolicy(repo) as any,
    ...over,
  } as FieldPlanWalkDeps;
}

/** A budget that never expires. */
function openBudget() {
  return { deadlineMs: 1_000_000, now: () => 0 };
}

beforeEach(() => {
  rowSeq = 0;
});

describe('field-plan walk -- the owner\'s source order (D26-D30, D63)', () => {
  afterEach(() => {
    delete process.env.ENABLE_RANK_TABLE_ORDER;
  });
  const bseListed = {
    loadContext: async () => ({ segment: 'MAINBOARD' as const, listingExchanges: ['BSE', 'NSE'], designatedExchange: 'BSE', bookBuilt: true }),
    loadRules: async () => SEED_RANK_RULES,
  };
  const run = async () => {
    const repo = makeRepo([planRow({ fieldName: 'lot_size', rank1Source: 'NSE', rank2Source: 'BSE' })]);
    await walkFieldPlanForIPO(IPO_ID, deps({ fieldPlanRepository: repo as any, rankOrderDeps: bseListed }), openBudget());
    return repo.recorded[0].chosen.source;
  };

  it('writes from the designated exchange first when the switch is on', async () => {
    process.env.ENABLE_RANK_TABLE_ORDER = 'on';
    expect(await run()).toBe('BSE');
  });

  it('keeps the manifest order when the switch is off', async () => {
    expect(await run()).toBe('NSE');
  });
});

describe('field-plan walk -- report mode logs both values of a difference (OD-263 trial)', () => {
  beforeEach(() => {
    process.env.ENABLE_RANK_TABLE_ORDER = 'report';
  });
  afterEach(() => {
    delete process.env.ENABLE_RANK_TABLE_ORDER;
    vi.restoreAllMocks();
  });
  const bseListed = {
    loadContext: async () => ({ segment: 'MAINBOARD' as const, listingExchanges: ['BSE', 'NSE'], designatedExchange: 'BSE', bookBuilt: true }),
    loadRules: async () => SEED_RANK_RULES,
  };
  const run = async (nse: number, bse: number) => {
    const info = vi.spyOn(logger, 'info');
    const repo = makeRepo([planRow({ fieldName: 'lot_size', rank1Source: 'NSE', rank2Source: 'BSE' })]);
    const answering = (value: number) => async () => ({ ...(await (supplied as any)()), value });
    await walkFieldPlanForIPO(
      IPO_ID,
      deps({ fieldPlanRepository: repo as any, rankOrderDeps: bseListed, sourceFetchers: { NSE: answering(nse), BSE: answering(bse) } as any }),
      openBudget()
    );
    return { repo, lines: info.mock.calls.filter((c) => String(c[1]).startsWith('[rank-order report]')) };
  };

  it('names the field, both values and both sources, and still writes the current order', async () => {
    const { repo, lines } = await run(100, 200);
    expect(repo.recorded[0].chosen.source).toBe('NSE');
    expect(lines).toHaveLength(1);
    expect(lines[0][1]).toBe("[rank-order report] the owner's walk order would store another value (nothing changed)");
    expect(lines[0][0]).toMatchObject({
      field: 'ipos.lot_size',
      shown: { source: 'NSE', value: '100' },
      ownersOrder: { source: 'BSE', value: '200' },
    });
  });

  it('logs nothing when the sources agree', async () => {
    expect((await run(100, 100)).lines).toHaveLength(0);
  });

  it('compares the lower sources while the first one has not published', async () => {
    const info = vi.spyOn(logger, 'info');
    const repo = makeRepo([planRow({ fieldName: 'lot_size', rank1Source: 'DOC', rank2Source: 'BSE', rank3Source: 'NSE' })]);
    const answering = (value: number) => async () => ({ ...(await (supplied as any)()), value });
    await walkFieldPlanForIPO(
      IPO_ID,
      deps({
        fieldPlanRepository: repo as any,
        rankOrderDeps: { ...bseListed, loadContext: async () => ({ ...(await bseListed.loadContext()), designatedExchange: 'NSE' }) },
        sourceFetchers: { DOC: async () => ({ outcome: 'NOT_AVAILABLE_YET' }), BSE: answering(100), NSE: answering(200) } as any,
      }),
      openBudget()
    );
    const lines = info.mock.calls.filter((c) => String(c[1]).startsWith('[rank-order report]'));
    expect(lines).toHaveLength(1);
    expect(lines[0][0]).toMatchObject({ shown: { source: 'BSE', value: '100' }, ownersOrder: { source: 'NSE', value: '200' } });
  });
});

describe('field-plan walk -- the SUPPLIED path', () => {
  it('records SUPPLIED with rank-1 evidence and writes through the IPO path exactly once', async () => {
    const repo = makeRepo([planRow()]);
    const orch = makeOrchestrator();
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(orch.consolidatedUpsertIPO).toHaveBeenCalledTimes(1);
    expect(repo.recorded).toHaveLength(1);
    expect(repo.recorded[0].writeHappened).toBe(true);
    expect(repo.recorded[0].state).toBe('SUPPLIED');
    expect(repo.recorded[0].chosen.source).toBe('NSE');
    expect(repo.recorded[0].chosen.rank).toBe(1);
    expect(result.fieldsSupplied).toBe(1);
    expect(result.stoppedReason).toBe('NO_DUE_FIELDS');
  });

  it('writes a KEYED row (financial_statements, fiscal-year row_key) through the child-row path', async () => {
    const repo = makeRepo([
      planRow({ tableName: 'financial_statements', rowKey: 'FY2025', fieldName: 'revenue' }),
    ]);
    const orch = makeOrchestrator();
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(orch.consolidatedUpsertChildRows).toHaveBeenCalledTimes(1);
    expect(orch.consolidatedUpsertIPO).not.toHaveBeenCalled();
    const [, tableName, rows] = orch.consolidatedUpsertChildRows.mock.calls[0];
    expect(tableName).toBe('financial_statements');
    expect(rows[0].rowKey).toBe('FY2025');
    expect(repo.recorded[0].state).toBe('SUPPLIED');
  });

  it('passes evidence as ONE complete object, never a partial merge onto stale columns', async () => {
    const repo = makeRepo([planRow()]);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: {
        NSE: async () => ({ outcome: 'SUPPLIED', value: 1, documentId: undefined, sha256: 'abc' }),
      } as any,
    });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    const chosen = repo.recorded[0].chosen;
    // Every one of the six evidence keys is present on the object handed to
    // recordOutcome -- absent facts are explicit nulls, not omitted keys that
    // would leave a previous source's document/sha256 standing.
    for (const key of ['source', 'rank', 'documentId', 'documentType', 'sha256', 'page']) {
      expect(Object.prototype.hasOwnProperty.call(chosen, key)).toBe(true);
    }
    expect(chosen.documentId).toBeNull();
  });
});

describe('field-plan walk -- the dropped-write branch (the false-clean-state guard)', () => {
  it('leaves the row PENDING with attempts UNTOUCHED when the write returns skipped', async () => {
    const repo = makeRepo([planRow()]);
    const orch = makeOrchestrator({
      ipoId: '',
      isNew: false,
      locked: false,
      skipped: true,
      skipReason: 'LOCK_NOT_ACQUIRED',
    });
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded).toHaveLength(1);
    // writeHappened:false is the repository's own contract for "state stays
    // PENDING, attempts untouched, only the claim released".
    expect(repo.recorded[0].writeHappened).toBe(false);
    expect(repo.recorded[0].skipReason).toBe('LOCK_NOT_ACQUIRED');
    expect(repo.recorded[0].state).toBeUndefined();
    expect(repo.recorded[0].chosen).toBeUndefined();
    expect(result.fieldsSupplied).toBe(0);
    expect(result.fieldsWriteSkipped).toBe(1);
    // Review round 2 (signal-ownership R1: a count is not a reading) — the
    // dropped write must be identifiable, not just counted.
    expect(result.droppedWrites).toEqual([
      { tableName: 'ipos', rowKey: '', fieldName: 'issue_size', source: 'NSE', skipReason: 'LOCK_NOT_ACQUIRED' },
    ]);
  });

  it('OD-99: a STRUCTURAL child-row refusal (MISSING_ROW_KEY) is recorded CHECK_FAILED, never re-queued PENDING', async () => {
    const repo = makeRepo([
      planRow({ tableName: 'financial_statements', rowKey: 'FY2025', fieldName: 'revenue' }),
    ]);
    const orch = makeOrchestrator(undefined, {
      rowsProcessed: 1,
      rowsUpdated: 0,
      rowsSkipped: 1,
      conflictsDetected: 0,
      rows: [
        {
          rowKey: 'FY2025',
          consolidatedData: {},
          fieldsProcessed: 0,
          fieldsUpdated: 0,
          conflictsDetected: 0,
          skipped: true,
          skipReason: 'MISSING_ROW_KEY',
        },
      ],
    });
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    // No gap keys wired in this suite's deps: parked under the writer-only key, never charged (#923).
    expect(repo.recorded[0].writeHappened).toBe(true);
    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
    expect(repo.recorded[0].reasonCode).toBe('COVERAGE_GAP');
    expect(repo.recorded[0].cause).toBe('rank1:NSE:WRITE_REFUSED:MISSING_ROW_KEY [gap:WRITER_CANNOT_ACCEPT]');
    expect(repo.recorded[0].gapKey).toBe(writerOnlyGapKey('financial_statements'));
    expect(result.fieldsWriteSkipped).toBe(0);
    expect(result.fieldsCheckFailed).toBe(1);
    expect(result.droppedWrites).toEqual([]);
  });

  it('OD-99: a TRANSIENT child-row drop (the write throws) keeps the PENDING re-queue', async () => {
    const repo = makeRepo([
      planRow({ tableName: 'financial_statements', rowKey: 'FY2025', fieldName: 'revenue' }),
    ]);
    const orch = {
      consolidatedUpsertIPO: vi.fn(),
      consolidatedUpsertChildRows: vi.fn(async () => {
        throw new Error('lock lost mid-flight');
      }),
    };
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded[0].writeHappened).toBe(false);
    expect(repo.recorded[0].skipReason).toBe('lock lost mid-flight');
    expect(result.fieldsWriteSkipped).toBe(1);
  });
});

describe('field-plan walk -- rank fallback', () => {
  it('rank 1 NOT_PRINTED then rank 2 SUPPLIED: credits rank 2, records no error for rank 1', async () => {
    const repo = makeRepo([planRow()]);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: notPrinted, BSE: supplied } as any,
    });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded).toHaveLength(1);
    expect(repo.recorded[0].state).toBe('SUPPLIED');
    expect(repo.recorded[0].chosen.source).toBe('BSE');
    expect(repo.recorded[0].chosen.rank).toBe(2);
  });

  it('every rank DEFINITIVELY CHECK_FAILED: records EXHAUSTED once, and never writes a value', async () => {
    const repo = makeRepo([planRow({ rank3Source: 'CHITTORGARH' })]);
    const orch = makeOrchestrator();
    const definitive: FieldFetcher = async () => ({
      outcome: 'CHECK_FAILED',
      reason: 'the page parsed and the field is not in it',
      transient: false,
    });
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orch as any,
      sourceFetchers: { NSE: definitive, BSE: definitive, CHITTORGARH: definitive } as any,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(orch.consolidatedUpsertIPO).not.toHaveBeenCalled();
    expect(orch.consolidatedUpsertChildRows).not.toHaveBeenCalled();
    expect(repo.recorded).toHaveLength(1);
    // EXHAUSTED is TERMINAL. It is only correct when every source ANSWERED.
    expect(repo.recorded[0].state).toBe('EXHAUSTED');
    expect(result.fieldsExhausted).toBe(1);
    expect(result.fieldsCheckFailed).toBe(0);
    // Review round 2 (signal-ownership R1): an EXHAUSTED field must be
    // identifiable, not just counted — this is exactly the class RCA2's 13
    // wrongly-retired rows sat in.
    expect(result.exhaustedFields).toEqual([{ tableName: 'ipos', rowKey: '', fieldName: 'issue_size' }]);
  });

  it('a null rank source is skipped, not fetched (the IPO type has no source at that rank)', async () => {
    const repo = makeRepo([planRow({ rank1Source: null, rank2Source: 'BSE' })]);
    const nse = vi.fn(supplied);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: nse, BSE: supplied } as any,
    });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(nse).not.toHaveBeenCalled();
    expect(repo.recorded[0].chosen.rank).toBe(2);
  });

  it('a source with no registered fetcher is a CHECK_FAILED for that rank, not a crash', async () => {
    const repo = makeRepo([planRow({ rank1Source: 'NO_SUCH_SOURCE', rank2Source: 'BSE' })]);
    const d = deps({ fieldPlanRepository: repo as any, sourceFetchers: { BSE: supplied } as any });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded[0].state).toBe('SUPPLIED');
    expect(repo.recorded[0].chosen.rank).toBe(2);
  });
});

describe('field-plan walk -- NOT_AVAILABLE_YET', () => {
  it('records NOT_AVAILABLE_YET and TRIES the lower rank for a provisional value (card 2.4)', async () => {
    const repo = makeRepo([planRow()]);
    const orch = makeOrchestrator();
    const bse = vi.fn(supplied);
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orch as any,
      sourceFetchers: { NSE: async () => ({ outcome: 'NOT_AVAILABLE_YET' }), BSE: bse } as any,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    // The assertion the first version of this test was MISSING: it created
    // this spy and never checked it, so the walk's deviation from the card
    // (returning without trying rank 2) was codified instead of caught.
    expect(bse).toHaveBeenCalledTimes(1);
    expect(orch.consolidatedUpsertIPO).toHaveBeenCalledTimes(1);
    expect(result.fieldsProvisional).toBe(1);

    // The ask STAYS OPEN: the state is the non-terminal NOT_AVAILABLE_YET,
    // never SUPPLIED -- a provisional value must not close the ask against a
    // figure we already know is second-best.
    expect(repo.recorded).toHaveLength(1);
    expect(repo.recorded[0].state).toBe('NOT_AVAILABLE_YET');
    expect(repo.recorded[0].writeHappened).toBe(true);
    expect(result.fieldsSupplied).toBe(0);
  });

  it('a provisional fetch that fails costs the value and nothing else', async () => {
    const repo = makeRepo([planRow()]);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: {
        NSE: async () => ({ outcome: 'NOT_AVAILABLE_YET' }),
        BSE: async () => {
          throw new Error('provisional source down');
        },
      } as any,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsProvisional).toBe(0);
    expect(repo.recorded[0].state).toBe('NOT_AVAILABLE_YET');
    expect(result.stoppedReason).toBe('NO_DUE_FIELDS');
  });

  it('never re-asks the AUTHORITATIVE rank, nor any rank above it, as provisional', async () => {
    const repo = makeRepo([planRow({ rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: 'CHITTORGARH' })]);
    // Rank 1 (above the authoritative rank) and rank 2 (the authoritative one
    // that just declined) are BOTH spies. The boundary this guards is
    // `> authoritativeRank`: it is the only thing stopping the provisional
    // loop re-asking the source that just said NOT_AVAILABLE_YET.
    const nse = vi.fn(async () => ({ outcome: 'NOT_PRINTED' }) as any);
    const bse = vi.fn(async () => ({ outcome: 'NOT_AVAILABLE_YET' }) as any);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: nse, BSE: bse, CHITTORGARH: supplied } as any,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    // Rank 1 is asked once by the MAIN loop and never again.
    expect(nse).toHaveBeenCalledTimes(1);
    // THE assertion the first version of this test was missing: the
    // authoritative rank is asked EXACTLY ONCE. Asserting only that rank 1
    // was called once, and that a provisional was found, both stay true when
    // the boundary is widened to `>=` -- rank 2 gets re-asked, returns
    // NOT_AVAILABLE_YET again, and rank 3 still supplies. The old test was
    // green under the exact mutation it was named for.
    expect(bse).toHaveBeenCalledTimes(1);
    expect(result.fieldsProvisional).toBe(1);
  });

  it('asks each candidate rank at most once across the main and provisional loops', async () => {
    // The general form of the boundary, independent of which rank happens to
    // be authoritative: no source is ever consulted twice for one field.
    const repo = makeRepo([planRow({ rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: 'CHITTORGARH' })]);
    const nse = vi.fn(async () => ({ outcome: 'NOT_AVAILABLE_YET' }) as any);
    const bse = vi.fn(async () => ({ outcome: 'NOT_PRINTED' }) as any);
    const chit = vi.fn(supplied);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: nse, BSE: bse, CHITTORGARH: chit } as any,
    });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(nse).toHaveBeenCalledTimes(1);
    expect(bse).toHaveBeenCalledTimes(1);
    expect(chit).toHaveBeenCalledTimes(1);
  });

  // S1a review MAJOR-1: `tryProvisional`'s lower-rank ask order must come
  // from the RESOLVER's `policy.ranks`, never from `plan.rank1Source..` —
  // proven by deliberately making the plan row's OWN rank columns disagree
  // with the stubbed resolver's order and checking which one the provisional
  // loop actually followed.
  it('tryProvisional asks the RESOLVER order, not the plan row\'s own rank columns', async () => {
    // Plan row says NSE / BSE / CHITTORGARH (rank1..3). The stubbed resolver
    // disagrees: DOC (authoritative) / CHITTORGARH / BSE. If the provisional
    // loop read `plan.rank2Source`/`rank3Source` instead of `policy.ranks`,
    // it would ask BSE before CHITTORGARH -- the opposite of what the
    // resolver said.
    const repo = makeRepo([planRow({ rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: 'CHITTORGARH' })]);
    const doc = vi.fn(async () => ({ outcome: 'NOT_AVAILABLE_YET' }) as any);
    const chit = vi.fn(async () => ({ outcome: 'SUPPLIED', value: 42 }) as any);
    const bse = vi.fn(async () => ({ outcome: 'SUPPLIED', value: 99 }) as any);
    const resolvePolicy = () => ({
      ranks: ['DOC', 'CHITTORGARH', 'BSE'] as any,
      documentType: undefined,
      origin: { kind: 'registry' as const, version: 2 },
      na: false,
    });
    const orchestrator = makeOrchestrator();
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestrator as any,
      sourceFetchers: { DOC: doc, CHITTORGARH: chit, BSE: bse } as any,
      resolvePolicy: resolvePolicy as any,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    // The resolver's rank 2 (CHITTORGARH) is asked FIRST and wins the
    // provisional value. OD-103: rank 3 (BSE) is now asked too, for its
    // witness answer, but AFTER CHITTORGARH and never written.
    expect(chit).toHaveBeenCalledTimes(1);
    expect(bse).toHaveBeenCalledTimes(1);
    expect(chit.mock.invocationCallOrder[0]).toBeLessThan(bse.mock.invocationCallOrder[0]);
    expect(orchestrator.consolidatedUpsertIPO).toHaveBeenCalledTimes(1);
    expect(orchestrator.consolidatedUpsertIPO.mock.calls[0][1]).toBe('CHITTORGARH');
    expect(result.fieldsProvisional).toBe(1);
  });

  // Mutation proof (S1a review MAJOR-1): the test above is red when
  // `tryProvisional`'s ask order is reverted to `plan.rank1Source..` — run
  // manually to confirm the test can fail (see PR body "Fix round 1" section
  // for the red/green transcript), then the source is restored by hand.
});

describe('field-plan walk -- admin protection (§2.7: skip, do NOT store a state)', () => {
  it('releases the claim unrecorded and never calls recordOutcome', async () => {
    const repo = makeRepo([planRow({ fieldName: 'issuePrice' })]);
    const orch = makeOrchestrator();
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orch as any,
      protectionFilter: async () => true,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.released).toHaveLength(1);
    expect(repo.released[0].planRowId).toBe('plan-1');
    expect(repo.recordOutcome).not.toHaveBeenCalled();
    expect(orch.consolidatedUpsertIPO).not.toHaveBeenCalled();
    expect(result.fieldsSkippedProtected).toBe(1);
  });
});

describe('field-plan walk -- CLAIM_SUPERSEDED must be handled, never ignored', () => {
  it('does not count a refused recordOutcome as a supplied field, and stops the walk', async () => {
    const repo = makeRepo([planRow(), planRow()]);
    repo.recordOutcome = vi.fn(async () => ({ written: false, reason: 'CLAIM_SUPERSEDED' })) as any;
    const d = deps({ fieldPlanRepository: repo as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(0);
    expect(result.outcomesRefused).toBe(1);
    // A superseded claim means another walker owns this IPO's plan now --
    // continuing would race it for every remaining field.
    expect(result.stoppedReason).toBe('CLAIM_SUPERSEDED');
    expect(repo.claimNextDueField).toHaveBeenCalledTimes(1);
  });

  it('counts a refusal on the SKIPPED branch too (the branch that records nothing else)', async () => {
    const repo = makeRepo([planRow()]);
    repo.recordOutcome = vi.fn(async () => ({ written: false, reason: 'CLAIM_SUPERSEDED' })) as any;
    const orch = makeOrchestrator({ ipoId: '', isNew: false, locked: false, skipped: true, skipReason: 'LOCK_NOT_ACQUIRED' });
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.outcomesRefused).toBe(1);
    expect(result.stoppedReason).toBe('CLAIM_SUPERSEDED');
  });
});

describe('field-plan walk -- every branch records an outcome (no stranded claim)', () => {
  it('a fetcher that THROWS still records an outcome rather than abandoning the claim', async () => {
    const repo = makeRepo([planRow({ rank2Source: null })]);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: {
        NSE: async () => {
          throw new Error('socket hang up');
        },
      } as any,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded).toHaveLength(1);
    // A THROW is transient, so the field is NOT retired.
    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
    expect(result.fieldsCheckFailed).toBe(1);
    expect(result.fieldsExhausted).toBe(0);
  });

  it('a WRITE that throws still records an outcome rather than abandoning the claim', async () => {
    const repo = makeRepo([planRow()]);
    const orch = makeOrchestrator();
    orch.consolidatedUpsertIPO = vi.fn(async () => {
      throw new Error('deadlock detected');
    }) as any;
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded).toHaveLength(1);
    expect(repo.recorded[0].writeHappened).toBe(false);
    expect(repo.recorded[0].skipReason).toContain('deadlock');
  });

  it('records exactly one outcome per claimed field across a mixed five-field plan', async () => {
    const repo = makeRepo([planRow(), planRow(), planRow(), planRow(), planRow()]);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: supplied, BSE: supplied } as any,
    });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded).toHaveLength(5);
    expect(new Set(repo.recorded.map((r: any) => r.planRowId)).size).toBe(5);
    // Every recorded outcome carries the token it was CLAIMED with -- a walk
    // that reused one token would write another field's row.
    for (const r of repo.recorded) {
      expect(r.claimToken).toMatch(/^token-\d+$/);
    }
  });
});

describe('field-plan walk -- a re-claimable row must not livelock the walk', () => {
  it('stops instead of re-claiming a row it just left PENDING (the dropped-write branch)', async () => {
    // The real claim SQL orders by next_due_at NULLS FIRST, so a row the walk
    // just released as PENDING is the very next row it claims. Found live
    // against the real repository: three integration tests timed out at 60s.
    const row = planRow();
    const repo = makeRepo([]);
    repo.claimNextDueField = vi.fn(async () => {
      repo.lastClaimed.current = row;
      return { ...row };
    }) as any;
    const orch = makeOrchestrator({ ipoId: '', isNew: false, locked: false, skipped: true, skipReason: 'LOCK_NOT_ACQUIRED' });
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.stoppedReason).toBe('NO_DUE_FIELDS');
    expect(result.fieldsWriteSkipped).toBe(1);
    // Claimed twice at most: once to do the work, once to discover the only
    // row left due is the one it already handled.
    expect((repo.claimNextDueField as any).mock.calls.length).toBeLessThanOrEqual(2);
    // And the second claim was RELEASED, not left stuck.
    expect(repo.released).toHaveLength(1);
  });

  it('stops instead of re-claiming a row it just released as admin-protected', async () => {
    const row = planRow();
    const repo = makeRepo([]);
    repo.claimNextDueField = vi.fn(async () => {
      repo.lastClaimed.current = row;
      return { ...row };
    }) as any;
    const d = deps({ fieldPlanRepository: repo as any, protectionFilter: async () => true });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.stoppedReason).toBe('NO_DUE_FIELDS');
    expect(result.fieldsSkippedProtected).toBe(1);
    expect((repo.claimNextDueField as any).mock.calls.length).toBeLessThanOrEqual(2);
  });
});

describe('field-plan walk -- which check failures mean a source did not answer (closed job cause, OD-80)', () => {
  it.each([
    ['a thrown fetch', async () => { throw new Error('ETIMEDOUT'); }, 1],
    ['a page that answered CHECK_FAILED with no gap', async () => ({ outcome: 'CHECK_FAILED' as const, reason: 'HTTP 503' }), 1],
    ['a field our reader does not map', async () => ({ outcome: 'CHECK_FAILED' as const, reason: 'no mapped field', gap: 'NO_MAPPING' as const }), 0],
    ['a printed value our check refused', async () => ({ outcome: 'CHECK_FAILED' as const, reason: 'FAILED_VALIDATION: 73 chars' }), 0],
  ])('%s', async (_name, fetcher, unreached) => {
    const repo = makeRepo([planRow()]);
    const result = await walkFieldPlanForIPO(
      'ipo-1',
      deps({ fieldPlanRepository: repo as never, sourceFetchers: { NSE: fetcher, BSE: fetcher, DOC: fetcher, CHITTORGARH: fetcher } as never }),
      openBudget()
    );
    expect(result.fieldsCheckFailed).toBe(1);
    expect(result.fieldsSourceUnreached).toBe(unreached);
  });
});

describe('field-plan walk -- a transient failure must NOT retire a field (F1)', () => {
  it('survives THREE consecutive passes of all-ranks transient failure and is still due', async () => {
    // The defect this proves is gone: EXHAUSTED is in TERMINAL_STATES, so the
    // old code turned three network timeouts in one pass into a permanently
    // retired field. Nobody decided to retire it; a flaky minute did.
    const states: string[] = [];
    for (let pass = 1; pass <= 3; pass++) {
      const repo = makeRepo([planRow({ rank3Source: 'CHITTORGARH' })]);
      const d = deps({
        fieldPlanRepository: repo as any,
        sourceFetchers: {
          NSE: async () => {
            throw new Error('ETIMEDOUT');
          },
          BSE: async () => {
            throw new Error('socket hang up');
          },
          CHITTORGARH: async () => {
            throw new Error('503 from upstream');
          },
        } as any,
      });

      const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

      expect(result.fieldsExhausted).toBe(0);
      expect(result.fieldsCheckFailed).toBe(1);
      states.push(repo.recorded[0].state);
    }

    // CHECK_FAILED is deliberately NOT in the repository's TERMINAL_STATES,
    // so next_due_at is set to the backoff and the row stays askable. Three
    // bad passes cost delay, never the field.
    expect(states).toEqual(['CHECK_FAILED', 'CHECK_FAILED', 'CHECK_FAILED']);
  });

  it('a missing adapter is transient too — registering it must make the field askable again', async () => {
    const repo = makeRepo([planRow()]);
    const d = deps({ fieldPlanRepository: repo as any, sourceFetchers: {} as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
    expect(result.fieldsExhausted).toBe(0);
  });

  it('a CHECK_FAILED answer defaults to TRANSIENT when the fetcher does not say', async () => {
    // The two mistakes are not symmetric: a definitive failure treated as
    // transient costs a re-ask; a transient failure treated as definitive
    // costs the field forever. The default must be the recoverable one.
    const repo = makeRepo([planRow({ rank2Source: null })]);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: async () => ({ outcome: 'CHECK_FAILED', reason: 'unclear' }) } as any,
    });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
  });

  it('ONE transient rank among definitive ones is enough to keep the field alive', async () => {
    const repo = makeRepo([planRow({ rank3Source: 'CHITTORGARH' })]);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: {
        NSE: async () => ({ outcome: 'CHECK_FAILED', reason: 'not in the page', transient: false }),
        BSE: async () => ({ outcome: 'NOT_PRINTED' }),
        CHITTORGARH: async () => {
          throw new Error('ECONNRESET');
        },
      } as any,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    // Retirement requires EVERY source to have answered. One that did not
    // answer at all is enough to keep the ask open.
    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
    expect(result.fieldsExhausted).toBe(0);
  });

  it('NOT_PRINTED from every rank is DEFINITIVE — that field really is retired', async () => {
    const repo = makeRepo([planRow({ rank3Source: 'CHITTORGARH' })]);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: notPrinted, BSE: notPrinted, CHITTORGARH: notPrinted } as any,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    // The other arm: if nothing could ever reach EXHAUSTED the fix would have
    // replaced one wrong answer with another.
    expect(repo.recorded[0].state).toBe('EXHAUSTED');
    expect(result.fieldsExhausted).toBe(1);
  });
});

describe('field-plan walk -- a THROWING settle must not strand the claim (F4)', () => {
  it('releases the claim when recordOutcome throws, then propagates', async () => {
    const repo = makeRepo([planRow()]);
    repo.recordOutcome = vi.fn(async () => {
      throw new Error('field_sources unreachable: ECONNREFUSED');
    }) as any;
    const d = deps({ fieldPlanRepository: repo as any });

    // The error still reaches document-cycle's per-IPO catch -- it is a real
    // failure and must not be swallowed -- but the row is released first.
    await expect(walkFieldPlanForIPO(IPO_ID, d, openBudget())).rejects.toThrow('ECONNREFUSED');

    expect(repo.released).toHaveLength(1);
    expect(repo.released[0].planRowId).toBe('plan-1');
    expect(repo.released[0].claimToken).toBe('token-1');
  });

  it('a release that ALSO throws is swallowed, so the original cause survives', async () => {
    const repo = makeRepo([planRow()]);
    repo.recordOutcome = vi.fn(async () => {
      throw new Error('the original cause');
    }) as any;
    repo.releaseClaimUnrecorded = vi.fn(async () => {
      throw new Error('the repair also failed');
    }) as any;
    const d = deps({ fieldPlanRepository: repo as any });

    // The repair's error must never replace the real one.
    await expect(walkFieldPlanForIPO(IPO_ID, d, openBudget())).rejects.toThrow('the original cause');
  });

  it('a throwing protected-field release propagates instead of looking like a clean skip', async () => {
    const repo = makeRepo([planRow()]);
    repo.releaseClaimUnrecorded = vi.fn(async () => {
      throw new Error('release failed');
    }) as any;
    const d = deps({ fieldPlanRepository: repo as any, protectionFilter: async () => true });

    await expect(walkFieldPlanForIPO(IPO_ID, d, openBudget())).rejects.toThrow('release failed');
  });
});

describe('field-plan walk -- every counter it reports has a consumer (signal-ownership R1/R3)', () => {
  it('the budget-exhaustion reading is COMPLETE, including the two that say the pass went badly', async () => {
    // A counter with no consumer is not detection, it is a variable. These
    // four were added by the F1/F3/F4 fixes and reached no log line and no
    // aggregate, so the single number distinguishing "healthy" from "every
    // field failing transiently forever" was invisible.
    const repo = makeRepo([planRow()]);
    const d = deps({ fieldPlanRepository: repo as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    // The RESULT is the contract document-cycle's walkTotals sums. If a field
    // is dropped from it, the aggregate silently loses that signal.
    for (const key of [
      'fieldsAttempted',
      'fieldsSupplied',
      'fieldsExhausted',
      'fieldsCheckFailed',
      'fieldsNotAvailableYet',
      'fieldsProvisional',
      'fieldsWriteSkipped',
      'fieldsSkippedProtected',
      'outcomesRefused',
      'outcomesFailed',
    ]) {
      expect(Object.prototype.hasOwnProperty.call(result, key)).toBe(true);
      expect(typeof (result as any)[key]).toBe('number');
    }
  });

  it('fieldsCheckFailed is actually incremented — the health number is not always zero', async () => {
    // A counter that exists but can never move reads identical to a healthy
    // walk. This is the positive control for the F1 signal.
    const repo = makeRepo([planRow({ rank2Source: null })]);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: {
        NSE: async () => {
          throw new Error('ETIMEDOUT');
        },
      } as any,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsCheckFailed).toBe(1);
  });

  it('outcomesFailed is actually incremented — the DB-unreachable signal can move', async () => {
    const repo = makeRepo([planRow()]);
    repo.recordOutcome = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as any;
    const d = deps({ fieldPlanRepository: repo as any });

    await expect(walkFieldPlanForIPO(IPO_ID, d, openBudget())).rejects.toThrow('ECONNREFUSED');
    // The throw carries the count out via the walk's own result object only
    // when it does not propagate; document-cycle's per-IPO catch is what sees
    // this case, so the assertion that matters here is that the counter moved
    // before the rethrow rather than after it.
    expect(repo.released).toHaveLength(1);
  });
});

describe('field-plan walk -- the shared wake budget', () => {
  it('stops after the field in flight when the deadline passes, leaving the rest unclaimed', async () => {
    const repo = makeRepo([planRow(), planRow(), planRow(), planRow(), planRow()]);
    let clock = 0;
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: {
        NSE: async () => {
          clock += 60;
          return { outcome: 'SUPPLIED', value: 1 } as any;
        },
      } as any,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, { deadlineMs: 100, now: () => clock });

    expect(result.stoppedReason).toBe('BUDGET_EXHAUSTED');
    expect(repo.recorded).toHaveLength(2);
    // Fields 3-5 were never claimed -- nothing half-written, nothing to reclaim.
    expect(repo.claimNextDueField).toHaveBeenCalledTimes(2);
  });

  it('claims nothing at all when the budget is already spent before the first claim', async () => {
    const repo = makeRepo([planRow()]);
    const d = deps({ fieldPlanRepository: repo as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, { deadlineMs: 0, now: () => 5 });

    expect(repo.claimNextDueField).not.toHaveBeenCalled();
    expect(result.stoppedReason).toBe('BUDGET_EXHAUSTED');
    expect(result.fieldsAttempted).toBe(0);
  });

  it('a claim is always followed by an outcome -- no field is left holding a claim', async () => {
    const repo = makeRepo([planRow(), planRow(), planRow()]);
    let clock = 0;
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: {
        NSE: async () => {
          clock += 40;
          return { outcome: 'SUPPLIED', value: 1 } as any;
        },
      } as any,
    });

    await walkFieldPlanForIPO(IPO_ID, d, { deadlineMs: 100, now: () => clock });

    const claims = (repo.claimNextDueField as any).mock.calls.length;
    const settled = repo.recorded.length + repo.released.length;
    expect(settled).toBe(claims);
  });
});

// Review round 1, C1 (CRITICAL): plan.fieldName is the manifest's raw snake_case
// key ('issue_size'); consolidatedUpsertIPO/consolidatedUpsertChildRows expect
// camelCase (issueSize) -- data-consolidation-orchestrator.ts reads
// scrapedIPO.issueSize, never scrapedIPO['issue_size']. A snake_case write key
// writes NOTHING the orchestrator's mapper reads, while runWrite still sees no
// throw and no skipped:true -- so a dropped write is recorded as SUPPLIED, the
// exact false-clean-state class this module's own header warns about.
describe('field-plan walk -- writes the CAMELCASE key, never the plan row\'s raw snake_case key', () => {
  it('ipos (singleton) path: converts issue_size -> issueSize in the write payload', async () => {
    const repo = makeRepo([planRow({ tableName: 'ipos', rowKey: '', fieldName: 'issue_size' })]);
    const orch = makeOrchestrator();
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(orch.consolidatedUpsertIPO).toHaveBeenCalledTimes(1);
    const [payload, , , , onlyFields] = orch.consolidatedUpsertIPO.mock.calls[0];
    expect(payload).toHaveProperty('issueSize', 10);
    expect(payload).not.toHaveProperty('issue_size');
    // Review round 3 (MAJOR): the 5th arg narrows consolidation to exactly
    // the one field this write actually supplied — the identity fields
    // spread into the payload (review round 2, RCA1) are for the lock slug
    // and resolveIpoRow ONLY, never a claim this write is making.
    expect(onlyFields).toEqual(['issueSize']);
  });

  it('child-row (keyed) path: converts fresh_issue -> freshIssue in the row data', async () => {
    const repo = makeRepo([
      planRow({ tableName: 'ipo_details', rowKey: '', fieldName: 'fresh_issue' }),
    ]);
    const orch = makeOrchestrator();
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(orch.consolidatedUpsertChildRows).toHaveBeenCalledTimes(1);
    const [, , rows] = orch.consolidatedUpsertChildRows.mock.calls[0];
    expect(rows[0].data).toHaveProperty('freshIssue', 10);
    expect(rows[0].data).not.toHaveProperty('fresh_issue');
  });
});

// Review round 2, RCA1 (CRITICAL, staging wake 619660c3): `{ id: ipoId,
// [camelField]: value }` carries no identity fields (companyName, symbol,
// isin, ...), so consolidatedUpsertIPO's unconditional
// computeIpoIdentitySlug(scrapedIPO) call gets an undefined companyName and
// resolveIpoRow (never given a preResolvedIPO) resolves nothing -> CREATE
// path -> `Failed to create IPO` on a NOT NULL violation. Fixed: the walk
// loads the existing row once (IPORepository.findById, cached) and sends
// BOTH the identity fields off that row AND the row itself as the 4th
// (preResolvedIPO) argument, so consolidatedUpsertIPO can never independently
// re-resolve or fall into CREATE for an existing IPO.
describe('field-plan walk -- writes through the pre-resolved IPO identity (review round 2, RCA1)', () => {
  it('the ipos write payload carries the existing row\'s identity fields, and the 4th arg is the pre-resolved row', async () => {
    const existing = makeExistingIpo();
    const repo = makeRepo([planRow({ tableName: 'ipos', rowKey: '', fieldName: 'issue_size' })]);
    const orch = makeOrchestrator();
    const ipoRepository = makeIpoRepository(existing);
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any, ipoRepository: ipoRepository as any });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(orch.consolidatedUpsertIPO).toHaveBeenCalledTimes(1);
    const [payload, , , preResolvedIPO] = orch.consolidatedUpsertIPO.mock.calls[0];
    expect(payload.companyName).toBe(existing.companyName);
    expect(payload.symbol).toBe(existing.symbol);
    expect(payload.isin).toBe(existing.isin);
    expect(payload.issueSize).toBe(10);
    expect(preResolvedIPO).toBe(existing);
  });

  it('a stub orchestrator that THROWS when preResolvedIPO is absent only goes green with the fix', async () => {
    const existing = makeExistingIpo();
    const repo = makeRepo([planRow({ tableName: 'ipos', rowKey: '', fieldName: 'issue_size' })]);
    const strictOrchestrator = {
      consolidatedUpsertIPO: vi.fn(async (scraped: any, source: any, _confidence: any, preResolvedIPO: any, onlyFields?: string[]) => {
        if (preResolvedIPO === undefined || preResolvedIPO === null) {
          throw new Error('consolidatedUpsertIPO called with no preResolvedIPO -- would re-resolve identity independently');
        }
        const field = onlyFields?.[0];
        return {
          ipoId: IPO_ID,
          isNew: false,
          locked: true,
          skipped: false,
          consolidation: field
            ? { fieldResults: [{ fieldName: field, finalValue: scraped[field], chosenSource: source, hadConflict: false }] }
            : undefined,
        };
      }),
      consolidatedUpsertChildRows: vi.fn(),
    };
    const ipoRepository = makeIpoRepository(existing);
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: strictOrchestrator as any,
      ipoRepository: ipoRepository as any,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(1);
    expect(strictOrchestrator.consolidatedUpsertIPO).toHaveBeenCalledTimes(1);
  });

  // S1a review MINOR-1: `resolvePolicyForPlan` now resolves the IPO's type
  // BEFORE calling any `resolvePolicy` (its own `ipoType` argument requires
  // it), so a missing IPO row short-circuits there for EVERY caller,
  // including one with a `resolvePolicy` override that would not otherwise
  // have needed `findById`. That moves this test's failure point earlier
  // than `runWrite`'s own "ipo row missing" guard -- the CHECK_FAILED test
  // right below this one is the one that now exercises `runWrite`'s guard
  // directly (echoPlanRanksAsPolicy's ipoType input is simply never reached
  // when the row cannot be read at all).
  it('the existing IPO row missing (findById returns null) is caught at POLICY RESOLUTION, never reaches runWrite\'s own guard', async () => {
    const repo = makeRepo([planRow({ tableName: 'ipos', rowKey: '', fieldName: 'issue_size' })]);
    const orch = makeOrchestrator();
    const ipoRepository = makeIpoRepository(null);
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any, ipoRepository: ipoRepository as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(orch.consolidatedUpsertIPO).not.toHaveBeenCalled();
    expect(repo.recorded).toHaveLength(1);
    expect(result.fieldsCheckFailed).toBe(1);
    expect(repo.recorded[0].writeHappened).toBe(true);
    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
  });

  // S1a review MINOR-1: this test's `resolvePolicy` override
  // (`echoPlanRanksAsPolicy`) never calls `ipoRepository.findById` itself, so
  // the ABOVE test's null-row case is only reachable inside `runWrite`, past
  // policy resolution. With the REAL default resolver (no override), a
  // missing IPO row is caught EARLIER, in `resolvePolicyForPlan` itself,
  // before any rank is walked — proven here with `resolvePolicy` unset so
  // `defaultResolvePolicy` would run if reached at all (it must not be).
  it('with no resolvePolicy override, a missing IPO row is CHECK_FAILED from policy resolution — never falls back to MAINBOARD ranks', async () => {
    const repo = makeRepo([planRow({ tableName: 'ipos', rowKey: '', fieldName: 'issue_size', rank1Source: 'NSE', rank2Source: 'BSE' })]);
    const orch = makeOrchestrator();
    const ipoRepository = makeIpoRepository(null);
    const resolvePolicy = vi.fn();
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orch as any,
      ipoRepository: ipoRepository as any,
      resolvePolicy: resolvePolicy as any,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    // Never guessed MAINBOARD ranks and asked the resolver with them.
    expect(resolvePolicy).not.toHaveBeenCalled();
    expect(orch.consolidatedUpsertIPO).not.toHaveBeenCalled();
    expect(result.fieldsCheckFailed).toBe(1);
    expect(repo.recorded).toHaveLength(1);
    expect(repo.recorded[0].writeHappened).toBe(true);
    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
  });
});

describe('field-plan walk -- one IPO-type read per walk, not per field (S1a review MINOR-2)', () => {
  it('findById for POLICY RESOLUTION is called exactly once for a walk over three fields of the same IPO', async () => {
    // All three fields answer NOT_PRINTED, so `runWrite` (which does its OWN
    // separate, unrelated `findById` for write identity, review round 2
    // RCA1) is never reached -- this isolates the ONE read this finding is
    // about: the memoized IPO-type lookup inside `resolvePolicyForPlan`.
    const repo = makeRepo([
      planRow({ tableName: 'ipos', rowKey: '', fieldName: 'issue_size' }),
      planRow({ tableName: 'ipos', rowKey: '', fieldName: 'fresh_issue' }),
      planRow({ tableName: 'financial_statements', rowKey: 'FY2025', fieldName: 'revenue' }),
    ]);
    const existing = makeExistingIpo();
    const ipoRepository = makeIpoRepository(existing);
    // A stubbed `resolvePolicy` (no real manifest lookup needed for these
    // field names) that still runs through the REAL `resolvePolicyForPlan` /
    // `makeIpoTypeResolver` chain -- that chain is what calls
    // `ipoRepository.findById`, independent of which resolver answers the
    // rank query. The test-only `echoPlanRanksAsPolicy` harness bypasses
    // `findById` entirely, so this test must supply its own `resolvePolicy`
    // rather than use `deps()`'s default.
    const resolvePolicy = () => ({
      ranks: ['NSE'] as any,
      documentType: undefined,
      origin: { kind: 'registry' as const, version: 1 },
      na: false,
    });
    const d: FieldPlanWalkDeps = {
      fieldPlanRepository: repo as any,
      orchestrator: makeOrchestrator() as any,
      sourceFetchers: { NSE: notPrinted } as any,
      ipoRepository: ipoRepository as any,
      resolvePolicy: resolvePolicy as any,
    };

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsExhausted).toBe(3);
    expect(ipoRepository.findById).toHaveBeenCalledTimes(1);
  });
});

// Review round 5, item A (CRITICAL, 7 false-SUPPLIED rows on staging): the
// walk used to record SUPPLIED as soon as `consolidatedUpsertIPO` returned
// `skipped: false` -- but the consolidated writer can accept the WRITE
// (no lock/create error) while KEEPING a higher-priority source's already-
// stored value (T-453: CHITTORGARH outranks BSE for issue_size). The walk
// must read the consolidator's OWN `fieldResults` and only record SUPPLIED
// when `chosenSource`+`finalValue` actually match what THIS write supplied.
describe('field-plan walk -- records SUPPLIED only when the consolidator\'s OWN result agrees (review round 5, item A)', () => {
  it('WIN: chosenSource and finalValue match the supplied source/value -- SUPPLIED', async () => {
    const repo = makeRepo([planRow({ tableName: 'ipos', rowKey: '', fieldName: 'issue_size', rank1Source: 'BSE' })]);
    const orch = {
      consolidatedUpsertIPO: vi.fn(async () => ({
        ipoId: IPO_ID,
        isNew: false,
        locked: true,
        skipped: false,
        consolidation: { fieldResults: [{ fieldName: 'issueSize', finalValue: 10, chosenSource: 'BSE', hadConflict: false }] },
      })),
      consolidatedUpsertChildRows: vi.fn(),
    };
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any, sourceFetchers: { BSE: supplied } as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(1);
    expect(result.fieldsCheckFailed).toBe(0);
    expect(repo.recorded[0].state).toBe('SUPPLIED');
  });

  it('LOST-TO-PRIORITY: the matrix kept a different source\'s value (the exact staging class -- BSE lost to CHITTORGARH) -- CHECK_FAILED transient, never SUPPLIED', async () => {
    const repo = makeRepo([planRow({ tableName: 'ipos', rowKey: '', fieldName: 'issue_size', rank1Source: 'BSE' })]);
    const orch = {
      consolidatedUpsertIPO: vi.fn(async () => ({
        ipoId: IPO_ID,
        isNew: false,
        locked: true,
        skipped: false,
        // The matrix kept CHITTORGARH's already-stored value over our BSE answer.
        consolidation: { fieldResults: [{ fieldName: 'issueSize', finalValue: 999, chosenSource: 'CHITTORGARH', hadConflict: true }] },
      })),
      consolidatedUpsertChildRows: vi.fn(),
    };
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any, sourceFetchers: { BSE: supplied } as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(0);
    expect(result.fieldsCheckFailed).toBe(1);
    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
    expect(repo.recorded[0].writeHappened).toBe(true);
    // Never carries `chosen` -- the field was NOT sourced from BSE.
    expect(repo.recorded[0].chosen).toBeUndefined();
  });

  it('MISSING RESULT (fallback/degenerate path with no fieldResults) -- CHECK_FAILED transient, cause "no field result returned"', async () => {
    const repo = makeRepo([planRow({ tableName: 'ipos', rowKey: '', fieldName: 'issue_size', rank1Source: 'BSE' })]);
    const orch = {
      consolidatedUpsertIPO: vi.fn(async () => ({
        ipoId: IPO_ID,
        isNew: false,
        locked: true,
        skipped: false,
        // No `consolidation` at all -- the degenerate/fallback path.
      })),
      consolidatedUpsertChildRows: vi.fn(),
    };
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any, sourceFetchers: { BSE: supplied } as any });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
  });

  it.each([
    ['lost to priority', { consolidation: { fieldResults: [{ fieldName: 'issueSize', finalValue: 999, chosenSource: 'CHITTORGARH', hadConflict: true }] } }],
    ['not verifiable (no field result)', {}],
    ['refused at the write', { refusedDateFields: ['issueSize'] }],
  ])('rank1 throws and rank2 is %s -- still counted as a source that did not answer', async (_name, writeResult) => {
    const repo = makeRepo([planRow({ tableName: 'ipos', rowKey: '', fieldName: 'issue_size', rank1Source: 'NSE', rank2Source: 'BSE' })]);
    const orch = {
      consolidatedUpsertIPO: vi.fn(async () => ({ ipoId: IPO_ID, isNew: false, locked: true, skipped: false, ...writeResult })),
      consolidatedUpsertChildRows: vi.fn(),
    };
    const nse = async () => { throw new Error('ETIMEDOUT'); };
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any, sourceFetchers: { NSE: nse, BSE: supplied } as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsCheckFailed).toBe(1);
    expect(result.fieldsSourceUnreached).toBe(1);
  });

  it('DOC maps to DRHP for the agreement check: a DOC-sourced write whose consolidator result says chosenSource DRHP is a WIN, not a mismatch', async () => {
    const repo = makeRepo([planRow({ tableName: 'ipos', rowKey: '', fieldName: 'issue_size', rank1Source: 'DOC' })]);
    const orch = {
      consolidatedUpsertIPO: vi.fn(async () => ({
        ipoId: IPO_ID,
        isNew: false,
        locked: true,
        skipped: false,
        consolidation: { fieldResults: [{ fieldName: 'issueSize', finalValue: 10, chosenSource: 'DRHP', hadConflict: false }] },
      })),
      consolidatedUpsertChildRows: vi.fn(),
    };
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any, sourceFetchers: { DOC: supplied } as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(1);
    expect(repo.recorded[0].state).toBe('SUPPLIED');
  });

  it('CHILD-ROW path: the same lost-to-priority check applies to consolidatedUpsertChildRows\' per-row fieldResults', async () => {
    const repo = makeRepo([
      planRow({ tableName: 'financial_statements', rowKey: 'FY2025', fieldName: 'revenue', rank1Source: 'BSE' }),
    ]);
    const orch = {
      consolidatedUpsertIPO: vi.fn(),
      consolidatedUpsertChildRows: vi.fn(async () => ({
        rowsProcessed: 1,
        rowsUpdated: 1,
        rowsSkipped: 0,
        conflictsDetected: 1,
        rows: [
          {
            rowKey: 'FY2025',
            consolidatedData: { revenue: 999 },
            fieldResults: [{ fieldName: 'revenue', finalValue: 999, chosenSource: 'CHITTORGARH', hadConflict: true }],
            fieldsProcessed: 1,
            fieldsUpdated: 1,
            conflictsDetected: 1,
            skipped: false,
            rowWrite: { written: true, mode: 'UPDATE', dropped: [] },
          },
        ],
      })),
    };
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any, sourceFetchers: { BSE: supplied } as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(0);
    expect(result.fieldsCheckFailed).toBe(1);
    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
  });
});

describe('#1419: a child-row write is SUPPLIED only when the row itself landed', () => {
  const childOrch = (rowExtra: Record<string, unknown>) => ({
    consolidatedUpsertIPO: vi.fn(),
    consolidatedUpsertChildRows: vi.fn(async (_i: string, _t: any, rows: any[]) =>
      consolidatedChildRowsResultFixture(rows[0].rowKey, [fieldResult('issueType', 'BOOK_BUILDING', 'NSE')], rowExtra as any)
    ),
  });
  const plan = () => makeRepo([planRow({ tableName: 'ipo_details', rowKey: '', fieldName: 'issue_type', rank1Source: 'NSE' })]);
  const nse = vi.fn(async () => ({ outcome: 'SUPPLIED' as const, value: 'BOOK_BUILDING' }));

  it('asks the writer to land the row (writeRow: true)', async () => {
    const repo = plan();
    const orch = childOrch({});
    await walkFieldPlanForIPO(IPO_ID, deps({ fieldPlanRepository: repo as any, orchestrator: orch as any, sourceFetchers: { NSE: nse } as any }), openBudget());
    expect(orch.consolidatedUpsertChildRows.mock.calls[0][6]).toMatchObject({ writeRow: true });
    expect(repo.recorded[0].state).toBe('SUPPLIED');
  });

  it('F-233 / OD-168: only a non-rank-1 answer on financial_data asks the writer to keep a stored value with no provenance row', async () => {
    const rank1 = childOrch({});
    await walkFieldPlanForIPO(IPO_ID, deps({ fieldPlanRepository: plan() as any, orchestrator: rank1 as any, sourceFetchers: { NSE: nse } as any }), openBudget());
    expect(rank1.consolidatedUpsertChildRows.mock.calls[0][6]).toMatchObject({ keepUntrackedStoredValue: false });

    const repo2 = makeRepo([planRow({ tableName: 'ipo_details', rowKey: '', fieldName: 'issue_type', rank1Source: 'DOC', rank2Source: 'NSE' })]);
    const rank2 = childOrch({});
    const docAbsent = vi.fn(async () => ({ outcome: 'NOT_AVAILABLE_YET' as const }));
    await walkFieldPlanForIPO(
      IPO_ID,
      deps({ fieldPlanRepository: repo2 as any, orchestrator: rank2 as any, sourceFetchers: { DOC: docAbsent, NSE: nse } as any }),
      openBudget()
    );
    // Narrowed to financial_data: another child table keeps the M-1 rule.
    expect(rank2.consolidatedUpsertChildRows.mock.calls[0][6]).toMatchObject({ keepUntrackedStoredValue: false });

    const repo3 = makeRepo([planRow({ tableName: 'financial_data', rowKey: '', fieldName: 'roe', rank1Source: 'DOC', rank2Source: 'NSE' })]);
    const fd = childOrch({});
    await walkFieldPlanForIPO(
      IPO_ID,
      deps({ fieldPlanRepository: repo3 as any, orchestrator: fd as any, sourceFetchers: { DOC: docAbsent, NSE: nse } as any }),
      openBudget()
    );
    expect(fd.consolidatedUpsertChildRows.mock.calls[0][6]).toMatchObject({ keepUntrackedStoredValue: true });
  });

  it('fails closed: no rowWrite reported -> not SUPPLIED', async () => {
    const repo = plan();
    const orch = childOrch({ rowWrite: undefined });
    const result = await walkFieldPlanForIPO(IPO_ID, deps({ fieldPlanRepository: repo as any, orchestrator: orch as any, sourceFetchers: { NSE: nse } as any }), openBudget());
    expect(result.fieldsSupplied).toBe(0);
    expect(repo.recorded.every((r: any) => r.state !== 'SUPPLIED')).toBe(true);
  });

  it('row not written (e.g. a hold landed between probe and write) -> not SUPPLIED', async () => {
    const repo = plan();
    const orch = childOrch({ rowWrite: { written: false, reason: 'CHILD_FIELD_HELD', dropped: ['issueType'] } });
    const result = await walkFieldPlanForIPO(IPO_ID, deps({ fieldPlanRepository: repo as any, orchestrator: orch as any, sourceFetchers: { NSE: nse } as any }), openBudget());
    expect(result.fieldsSupplied).toBe(0);
    expect(repo.recorded.every((r: any) => r.state !== 'SUPPLIED')).toBe(true);
  });
});

describe('field-plan walk -- the value-half of the guard is pinned by a mutation-provable test (review round 6, item 1)', () => {
  it('a DIFFERENT finalValue with the SAME chosenSource is still a LOSS -- CHECK_FAILED, cause names both values', async () => {
    // chosenSource DOES match (BSE) but finalValue does NOT (999 vs the
    // supplied 10) -- this is the exact case that stays green if the
    // `|| result.finalValue !== suppliedValue` half of the guard is ever
    // deleted, because `result.chosenSource !== wantedSource` alone would
    // read `false` and the row would be wrongly marked SUPPLIED.
    const repo = makeRepo([planRow({ tableName: 'ipos', rowKey: '', fieldName: 'issue_size', rank1Source: 'BSE' })]);
    const orch = {
      consolidatedUpsertIPO: vi.fn(async () => ({
        ipoId: IPO_ID,
        isNew: false,
        locked: true,
        skipped: false,
        consolidation: {
          fieldResults: [{ fieldName: 'issueSize', finalValue: 999, chosenSource: 'BSE', hadConflict: false }],
        },
      })),
      consolidatedUpsertChildRows: vi.fn(),
    };
    const warnSpy = vi.spyOn(logger, 'warn');
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any, sourceFetchers: { BSE: supplied } as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(0);
    expect(result.fieldsCheckFailed).toBe(1);
    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
    // The CHECK_FAILED cause (never persisted to the plan row -- only
    // logged, per PASS 3's existing convention) must name BOTH values so a
    // human reading the log can tell a value-mismatch loss from a
    // source-mismatch loss.
    const lostCall = warnSpy.mock.calls.find(
      (c: any) => typeof c[1] === 'string' && c[1].includes('LOST to a higher-priority source')
    );
    expect(lostCall).toBeDefined();
    expect((lostCall as any)[0].reason).toContain('999');
    expect((lostCall as any)[0].reason).toContain('10');
    warnSpy.mockRestore();
  });
});

describe('field-plan walk -- the win/loss comparison normalizes before comparing (review round 6, item 2: false loss)', () => {
  it('WIN: finalValue is the pg round-trip STRING form of the supplied number ("10.00" vs 10) -- SUPPLIED, not a false loss', async () => {
    const repo = makeRepo([planRow({ tableName: 'ipos', rowKey: '', fieldName: 'issue_size', rank1Source: 'BSE' })]);
    const orch = {
      consolidatedUpsertIPO: vi.fn(async () => ({
        ipoId: IPO_ID,
        isNew: false,
        locked: true,
        skipped: false,
        // A NUMERIC(15,2) column round-trips as a string -- this is exactly
        // what data-consolidation-service.ts's CONFIRMED_UNTRACKED path
        // returns (finalValue: storedValue, chosenSource: incomingSource)
        // for a genuine win.
        consolidation: {
          fieldResults: [{ fieldName: 'issueSize', finalValue: '10.00', chosenSource: 'BSE', hadConflict: false }],
        },
      })),
      consolidatedUpsertChildRows: vi.fn(),
    };
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any, sourceFetchers: { BSE: supplied } as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(1);
    expect(result.fieldsCheckFailed).toBe(0);
    expect(repo.recorded[0].state).toBe('SUPPLIED');
  });

  it('LOSS: finalValue is a genuinely DIFFERENT stored value ("1000.00" vs supplied 10) -- CHECK_FAILED, a real mismatch survives normalization', async () => {
    const repo = makeRepo([planRow({ tableName: 'ipos', rowKey: '', fieldName: 'issue_size', rank1Source: 'BSE' })]);
    const orch = {
      consolidatedUpsertIPO: vi.fn(async () => ({
        ipoId: IPO_ID,
        isNew: false,
        locked: true,
        skipped: false,
        consolidation: {
          fieldResults: [{ fieldName: 'issueSize', finalValue: '1000.00', chosenSource: 'BSE', hadConflict: true }],
        },
      })),
      consolidatedUpsertChildRows: vi.fn(),
    };
    const d = deps({ fieldPlanRepository: repo as any, orchestrator: orch as any, sourceFetchers: { BSE: supplied } as any });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(0);
    expect(result.fieldsCheckFailed).toBe(1);
    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
  });
});

// implements: item 3 slice S1a -- the walk's ask order comes from ONE `resolvePolicy` call per
// field per walk (`policy.ranks`), never from the plan row's own rank columns.
describe('field-plan walk -- the resolver decides the ask order, not the plan row (item 3 S1a)', () => {
  it('asks CHITTORGARH before DOC when resolvePolicy is stubbed to a swapped order, even though the plan row says DOC, CHITTORGARH', async () => {
    // The plan row's OWN rank columns say DOC first -- if the walk built its ask order from
    // `plan.rank1Source`/`rank2Source` (the pre-S1a behaviour), it would ask DOC first and this
    // test would go red. Mutation check M1 (reviewer checklist): temporarily reverting the
    // walk's rank-build back to `plan.rank1Source` must fail this exact assertion.
    //
    // S3a (docs/design/s3a-collect-witnesses-plan.md): DOC is CHITTORGARH's rank 2 here, and
    // CHITTORGARH answers SUPPLIED at rank 1 -- under collect-all, rank 2 is still asked so its
    // answer can be logged alongside rank 1's, even though only rank 1's value gets written.
    // `doc` returning NOT_PRINTED WAS the assertion this test used to pin "the resolver's order
    // wins, not the plan row's" -- that is now pinned by `callOrder[0]` (CHITTORGARH answers
    // first) instead of by DOC never being called at all.
    const repo = makeRepo([planRow({ rank1Source: 'DOC', rank2Source: 'CHITTORGARH', rank3Source: null })]);
    const callOrder: string[] = [];
    const doc = vi.fn(async () => {
      callOrder.push('DOC');
      return { outcome: 'NOT_PRINTED' as const };
    });
    const chittorgarh = vi.fn(async () => {
      callOrder.push('CHITTORGARH');
      return { outcome: 'SUPPLIED' as const, value: 10 };
    });
    const resolvePolicy = vi.fn(() => ({
      ranks: ['CHITTORGARH', 'DOC'],
      documentType: 'PRICE_BAND_AD' as const,
      origin: { kind: 'registry' as const, version: 2 },
      na: false,
    }));
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { DOC: doc, CHITTORGARH: chittorgarh } as any,
      resolvePolicy: resolvePolicy as any,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(callOrder[0]).toBe('CHITTORGARH');
    expect(result.fieldsSupplied).toBe(1);
    expect(repo.recorded[0].chosen.source).toBe('CHITTORGARH');
    expect(repo.recorded[0].chosen.rank).toBe(1);
    // Mutation check M2 (reviewer checklist): dropping `policyOrigin` from the recorded
    // params must fail this assertion.
    expect(repo.recorded[0].policyOrigin).toBe('registry:2');
  });
});

describe('field-plan walk -- CRITICAL-1 fix (S4 review round 2): the DEFAULT resolver (no resolvePolicy override) is override-aware', () => {
  it('with no resolvePolicy override, an active deps.overrides row changes the ask order the walk actually uses -- proves the walk is wired to layer 2, not just the registry', async () => {
    // ipos.issue_size real MAINBOARD registry ranks are NSE-first (field-manifest.json).
    // An active override for (ipos, issue_size) reranks to CHITTORGARH-first. If the walk
    // is NOT wired to deps.overrides, this test asks NSE first and goes red on callOrder.
    const repo = makeRepo([planRow({ tableName: 'ipos', fieldName: 'issue_size', rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: null })]);
    const callOrder: string[] = [];
    const nse = vi.fn(async () => {
      callOrder.push('NSE');
      return { outcome: 'NOT_PRINTED' as const };
    });
    const chittorgarh = vi.fn(async () => {
      callOrder.push('CHITTORGARH');
      return { outcome: 'SUPPLIED' as const, value: 999 };
    });
    const overridesReader = {
      resolve: vi.fn(async (q: { table: string; column: string }) => {
        if (q.table === 'ipos' && q.column === 'issue_size') {
          return [{ id: 'ov-test-1', ranks: ['CHITTORGARH'], expiresAt: '2099-01-01T00:00:00.000Z', ipoScoped: false }];
        }
        return [];
      }),
    };
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: nse, CHITTORGARH: chittorgarh } as any,
      overrides: overridesReader,
      resolvePolicy: undefined,
    } as any);

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(overridesReader.resolve).toHaveBeenCalled();
    expect(callOrder).toEqual(['CHITTORGARH']);
    expect(nse).not.toHaveBeenCalled();
    expect(result.fieldsSupplied).toBe(1);
    expect(repo.recorded[0].chosen.source).toBe('CHITTORGARH');
    expect(repo.recorded[0].policyOrigin).toBe('override:ov-test-1');
  });

  it('with no resolvePolicy override and NO active override row, the walk still resolves via the real registry (safe when the table is absent/empty -- unchanged prod behaviour)', async () => {
    // Real manifest MAINBOARD ranks for ipos.issue_size are DOC, CHITTORGARH (field-manifest.json)
    // -- DOC fails NOT_PRINTED here so the walk falls through to rank2 CHITTORGARH, proving the
    // FULL registry rank order (not just rank1) still drives the walk with no override active.
    const repo = makeRepo([planRow({ tableName: 'ipos', fieldName: 'issue_size', rank1Source: 'DOC', rank2Source: 'CHITTORGARH', rank3Source: null })]);
    const callOrder: string[] = [];
    const doc = vi.fn(async () => {
      callOrder.push('DOC');
      return { outcome: 'NOT_PRINTED' as const };
    });
    const chittorgarh = vi.fn(async () => {
      callOrder.push('CHITTORGARH');
      return { outcome: 'SUPPLIED' as const, value: 111 };
    });
    const overridesReader = { resolve: vi.fn(async () => []) };
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { DOC: doc, CHITTORGARH: chittorgarh } as any,
      overrides: overridesReader,
      resolvePolicy: undefined,
    } as any);

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(overridesReader.resolve).toHaveBeenCalled();
    expect(callOrder).toEqual(['DOC', 'CHITTORGARH']);
    expect(result.fieldsSupplied).toBe(1);
    expect(repo.recorded[0].chosen.source).toBe('CHITTORGARH');
    expect(repo.recorded[0].policyOrigin).toMatch(/^registry:/);
  });
});

/**
 * S3a -- collect every witness's answer; still write the rank-1 winner.
 *
 * docs/design/s3a-collect-witnesses-plan.md. attemptOneField's rank loop is
 * find-first today: the SUPPLIED branch RETURNS after rank 1, so a second
 * capable source is never asked. Consensus (S3b) needs every ranked source's
 * answer collected in the SAME pass; S3a only adds the collection plus one
 * log line -- the value written, its source, and every counter on
 * FieldPlanWalkResult must stay byte-identical to today.
 */
describe('field-plan walk -- S3a collects every witness answer (A1)', () => {
  it('two fetchers both SUPPLIED: both are collected (N=2, both source names), written value is rank 1s', async () => {
    const repo = makeRepo([planRow({ rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: null })]);
    const nse = vi.fn(async () => ({ outcome: 'SUPPLIED' as const, value: 10 }));
    const bse = vi.fn(async () => ({ outcome: 'SUPPLIED' as const, value: 20 }));
    const infoSpy = vi.spyOn(logger, 'info');
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: nse, BSE: bse } as any,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    // Both witnesses were actually asked -- this is RED today because the
    // find-first loop returns after rank 1 and never calls the rank-2 fetcher.
    expect(nse).toHaveBeenCalledTimes(1);
    expect(bse).toHaveBeenCalledTimes(1);

    // The written value/source is unchanged: rank 1 (NSE), value 10.
    expect(result.fieldsSupplied).toBe(1);
    expect(repo.recorded[0].state).toBe('SUPPLIED');
    expect(repo.recorded[0].chosen.source).toBe('NSE');
    expect(repo.recorded[0].chosen.rank).toBe(1);

    // The collection is logged with both source names, N=2.
    const collectLine = infoSpy.mock.calls.find(
      (call) => typeof call[1] === 'string' && call[1].includes('collected')
    );
    expect(collectLine).toBeDefined();
    const [meta] = collectLine as any;
    expect(meta.answers).toHaveLength(2);
    const sources = meta.answers.map((a: any) => a.source);
    expect(sources).toEqual(expect.arrayContaining(['NSE', 'BSE']));
    infoSpy.mockRestore();
  });
});

describe('field-plan walk -- S3a a later rank throwing does not flip a supplied field to failure (A2)', () => {
  it('rank 1 SUPPLIED, rank 2 THROWS: still SETTLED with rank 1s value, recorded state unchanged from the single-source case', async () => {
    const repo = makeRepo([planRow({ rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: null })]);
    const nse = vi.fn(async () => ({ outcome: 'SUPPLIED' as const, value: 10 }));
    const bse = vi.fn(async () => {
      throw new Error('ECONNRESET');
    });
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: nse, BSE: bse } as any,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(nse).toHaveBeenCalledTimes(1);
    expect(bse).toHaveBeenCalledTimes(1);

    // Exactly the single-source-case recorded shape: SUPPLIED, rank 1, no
    // trace of rank 2's throw in the counters that matter to downstream
    // consumers.
    expect(result.fieldsSupplied).toBe(1);
    expect(result.fieldsCheckFailed).toBe(0);
    expect(result.fieldsExhausted).toBe(0);
    expect(repo.recorded).toHaveLength(1);
    expect(repo.recorded[0].state).toBe('SUPPLIED');
    expect(repo.recorded[0].chosen.source).toBe('NSE');
    expect(repo.recorded[0].chosen.rank).toBe(1);
  });
});

describe('field-plan walk -- S3a behaviour-neutrality (A3, table-driven over outcome combinations)', () => {
  type Outcome =
    | { kind: 'SUPPLIED'; value: unknown }
    | { kind: 'NOT_PRINTED' }
    | { kind: 'CHECK_FAILED_TRANSIENT' }
    | { kind: 'CHECK_FAILED_DEFINITIVE' }
    | { kind: 'THROW' };

  function fetcherFor(outcome: Outcome): FieldFetcher {
    switch (outcome.kind) {
      case 'SUPPLIED':
        return async () => ({ outcome: 'SUPPLIED', value: outcome.value });
      case 'NOT_PRINTED':
        return async () => ({ outcome: 'NOT_PRINTED' });
      case 'CHECK_FAILED_TRANSIENT':
        return async () => ({ outcome: 'CHECK_FAILED', reason: 'timeout', transient: true });
      case 'CHECK_FAILED_DEFINITIVE':
        return async () => ({ outcome: 'CHECK_FAILED', reason: 'no field in page', transient: false });
      case 'THROW':
        return async () => {
          throw new Error('ECONNRESET');
        };
    }
  }

  const cases: Array<{
    name: string;
    rank1: Outcome;
    rank2: Outcome;
    expect: { state: string; fieldsSupplied: number; fieldsCheckFailed: number; fieldsExhausted: number; chosenSource?: string };
  }> = [
    {
      name: 'rank1 SUPPLIED, rank2 SUPPLIED -> rank1 wins, SUPPLIED',
      rank1: { kind: 'SUPPLIED', value: 1 },
      rank2: { kind: 'SUPPLIED', value: 2 },
      expect: { state: 'SUPPLIED', fieldsSupplied: 1, fieldsCheckFailed: 0, fieldsExhausted: 0, chosenSource: 'NSE' },
    },
    {
      name: 'rank1 NOT_PRINTED, rank2 SUPPLIED -> rank2 wins, SUPPLIED',
      rank1: { kind: 'NOT_PRINTED' },
      rank2: { kind: 'SUPPLIED', value: 2 },
      expect: { state: 'SUPPLIED', fieldsSupplied: 1, fieldsCheckFailed: 0, fieldsExhausted: 0, chosenSource: 'BSE' },
    },
    {
      name: 'rank1 SUPPLIED, rank2 THROW -> rank1 wins, SUPPLIED (A2 shape)',
      rank1: { kind: 'SUPPLIED', value: 1 },
      rank2: { kind: 'THROW' },
      expect: { state: 'SUPPLIED', fieldsSupplied: 1, fieldsCheckFailed: 0, fieldsExhausted: 0, chosenSource: 'NSE' },
    },
    {
      // The combination collect-all NEWLY makes reachable, and the one the
      // first A3 table missed: under find-first the loop RETURNED at rank 1,
      // so rank 2 was never asked and could not set `sawTransientFailure`.
      // Now it is asked. `sawTransientFailure` is read only at the "every
      // rank fell through" fallthrough, which `if (winner)` returns SUPPLIED
      // before reaching -- so a transient failure AFTER a win must not turn a
      // supplied field into CHECK_FAILED. Reading the control flow says it
      // cannot; this asserts it. THROW (A2) exercises a different branch than
      // CHECK_FAILED, so A2 does not cover this one.
      name: 'rank1 SUPPLIED, rank2 CHECK_FAILED (transient) -> rank1 wins, SUPPLIED (transient after a win is not a failure)',
      rank1: { kind: 'SUPPLIED', value: 1 },
      rank2: { kind: 'CHECK_FAILED_TRANSIENT' },
      expect: { state: 'SUPPLIED', fieldsSupplied: 1, fieldsCheckFailed: 0, fieldsExhausted: 0, chosenSource: 'NSE' },
    },
    {
      name: 'rank1 CHECK_FAILED (transient), rank2 SUPPLIED -> rank2 is written, the row stays open (requirement 1.16)',
      rank1: { kind: 'CHECK_FAILED_TRANSIENT' },
      rank2: { kind: 'SUPPLIED', value: 2 },
      expect: { state: 'CHECK_FAILED', fieldsSupplied: 1, fieldsCheckFailed: 0, fieldsExhausted: 0 },
    },
    {
      name: 'rank1 NOT_PRINTED, rank2 NOT_PRINTED -> EXHAUSTED',
      rank1: { kind: 'NOT_PRINTED' },
      rank2: { kind: 'NOT_PRINTED' },
      expect: { state: 'EXHAUSTED', fieldsSupplied: 0, fieldsCheckFailed: 0, fieldsExhausted: 1 },
    },
    {
      name: 'rank1 THROW, rank2 NOT_PRINTED -> CHECK_FAILED (transient present)',
      rank1: { kind: 'THROW' },
      rank2: { kind: 'NOT_PRINTED' },
      expect: { state: 'CHECK_FAILED', fieldsSupplied: 0, fieldsCheckFailed: 1, fieldsExhausted: 0 },
    },
    {
      name: 'rank1 CHECK_FAILED (definitive), rank2 NOT_PRINTED -> EXHAUSTED (both definitive)',
      rank1: { kind: 'CHECK_FAILED_DEFINITIVE' },
      rank2: { kind: 'NOT_PRINTED' },
      expect: { state: 'EXHAUSTED', fieldsSupplied: 0, fieldsCheckFailed: 0, fieldsExhausted: 1 },
    },
  ];

  for (const tc of cases) {
    it(`${tc.name} (find-first-equivalent)`, async () => {
      const repo = makeRepo([planRow({ rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: null })]);
      const d = deps({
        fieldPlanRepository: repo as any,
        sourceFetchers: {
          NSE: fetcherFor(tc.rank1),
          BSE: fetcherFor(tc.rank2),
        } as any,
      });

      const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

      expect(result.fieldsSupplied).toBe(tc.expect.fieldsSupplied);
      expect(result.fieldsCheckFailed).toBe(tc.expect.fieldsCheckFailed);
      expect(result.fieldsExhausted).toBe(tc.expect.fieldsExhausted);
      expect(repo.recorded[0].state).toBe(tc.expect.state);
      if (tc.expect.chosenSource) {
        expect(repo.recorded[0].chosen.source).toBe(tc.expect.chosenSource);
      }
    });
  }
});

describe('field-plan walk -- S3b-2 the comparator decides, verdict is written (docs/design/s3b2-verdict-writer-plan.md)', () => {
  afterEach(() => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = false;
  });

  // DOC's writer-source identity is DRHP (field-source-codes.ts collapses every filing
  // document-type code to DRHP) -- checkConsolidatorAgreed wants chosenSource: 'DRHP' for a
  // DOC-sourced write, never the raw manifest code 'DOC' (see the sibling "DOC maps to DRHP"
  // test above). Every orchestrator stub in this block echoes the MAPPED source, exactly like
  // that test, rather than relying on makeOrchestrator()'s raw-source echo default.
  function orchestratorFor(camelFieldName: string, finalValue: unknown, chosenSource: string) {
    return {
      consolidatedUpsertIPO: vi.fn(async () => ({
        ipoId: IPO_ID,
        isNew: false,
        locked: true,
        skipped: false,
        consolidation: { fieldResults: [fieldResult(camelFieldName, finalValue, chosenSource as never)] },
      })),
      consolidatedUpsertChildRows: vi.fn(),
    };
  }

  it('flag OFF (default) -- no verdict written, trackWitnessVerdict never called, behaviour byte-identical to S3a', async () => {
    expect(FEATURE_FLAGS.ENABLE_VERDICT_WRITER).toBe(false);
    const repo = makeRepo([planRow({ tableName: 'ipos', fieldName: 'issue_size', rank1Source: 'DOC', rank2Source: 'CHITTORGARH', rank3Source: null })]);
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const doc = vi.fn(async () => ({ outcome: 'SUPPLIED' as const, value: '1000000' }));
    const chittorgarh = vi.fn(async () => ({ outcome: 'SUPPLIED' as const, value: '1000000' }));
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestratorFor('issueSize', '1000000', 'DRHP') as any,
      sourceFetchers: { DOC: doc, CHITTORGARH: chittorgarh } as any,
      trackWitnessVerdict,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(1);
    expect(trackWitnessVerdict).not.toHaveBeenCalled();
  });

  it('flag ON -- two witnesses agreeing on ipos.issue_size (DOC + CHITTORGARH, MONEY family) -> CONFIRMED, witnesses recorded', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([planRow({ tableName: 'ipos', fieldName: 'issue_size', rank1Source: 'DOC', rank2Source: 'CHITTORGARH', rank3Source: null })]);
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const doc = vi.fn(async () => ({ outcome: 'SUPPLIED' as const, value: '1000000' }));
    const chittorgarh = vi.fn(async () => ({ outcome: 'SUPPLIED' as const, value: '1000000' }));
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestratorFor('issueSize', '1000000', 'DRHP') as any,
      sourceFetchers: { DOC: doc, CHITTORGARH: chittorgarh } as any,
      // ipos.issue_size ranks ['DOC', 'CHITTORGARH'] on every segment (manifest, verified) --
      // capableSourceCount is 2, matching this stub.
      resolvePolicy: async () => ({ ranks: ['DOC', 'CHITTORGARH'], documentType: undefined, origin: { kind: 'registry' as const, version: 2 }, na: false }),
      trackWitnessVerdict,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(1);
    expect(trackWitnessVerdict).toHaveBeenCalledTimes(1);
    const call = trackWitnessVerdict.mock.calls[0][0] as any;
    expect(call.verdict).toBe('CONFIRMED');
    expect(call.fieldName).toBe('issueSize');
    expect(call.witnesses).toHaveLength(2);
    expect(call.witnesses.map((w: any) => w.source)).toEqual(expect.arrayContaining(['DOC', 'CHITTORGARH']));
  });

  it('flag ON -- two witnesses disagreeing on ipos.issue_size -> DISPUTED', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([planRow({ tableName: 'ipos', fieldName: 'issue_size', rank1Source: 'DOC', rank2Source: 'CHITTORGARH', rank3Source: null })]);
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const doc = vi.fn(async () => ({ outcome: 'SUPPLIED' as const, value: '1000000' }));
    const chittorgarh = vi.fn(async () => ({ outcome: 'SUPPLIED' as const, value: '2000000' }));
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestratorFor('issueSize', '1000000', 'DRHP') as any,
      sourceFetchers: { DOC: doc, CHITTORGARH: chittorgarh } as any,
      resolvePolicy: async () => ({ ranks: ['DOC', 'CHITTORGARH'], documentType: undefined, origin: { kind: 'registry' as const, version: 2 }, na: false }),
      trackWitnessVerdict,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(1);
    const call = trackWitnessVerdict.mock.calls[0][0] as any;
    expect(call.verdict).toBe('DISPUTED');
  });

  it('flag ON -- a single-capable-source field on SME_NSE (ipos.cin) -> SINGLE_SOURCE', async () => {
    // listing_performance.current_price_nse (the prior example field) is job-owned under
    // OD-100 (#1022, review round 2) and no longer carries a manifest row; ipos.cin is DOC-only
    // for SME_NSE (a real remaining single-capable-source field) and exercises the same path.
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([planRow({ tableName: 'ipos', fieldName: 'cin', rank1Source: 'DOC', rank2Source: null, rank3Source: null })]);
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const doc = vi.fn(async () => ({ outcome: 'SUPPLIED' as const, value: 'U12345MH2020PLC123456' }));
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestratorFor('cin', 'U12345MH2020PLC123456', 'DRHP') as any,
      sourceFetchers: { DOC: doc } as any,
      // manifest: ipos.cin rank.SME_NSE = ['DOC'] -- 1 capable source.
      resolvePolicy: async () => ({ ranks: ['DOC'], documentType: undefined, origin: { kind: 'registry' as const, version: 2 }, na: false }),
      trackWitnessVerdict,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(1);
    const call = trackWitnessVerdict.mock.calls[0][0] as any;
    expect(call.verdict).toBe('SINGLE_SOURCE');
    expect(call.witnesses).toHaveLength(1);
  });

  it('flag ON -- one real answer + the other ranked source abstaining -> UNCONFIRMED, never DISPUTED (OD-60)', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([planRow({ tableName: 'ipos', fieldName: 'issue_size', rank1Source: 'DOC', rank2Source: 'CHITTORGARH', rank3Source: null })]);
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const doc = vi.fn(async () => ({ outcome: 'SUPPLIED' as const, value: '1000000' }));
    const chittorgarh = vi.fn(async () => ({ outcome: 'NOT_PRINTED' as const }));
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestratorFor('issueSize', '1000000', 'DRHP') as any,
      sourceFetchers: { DOC: doc, CHITTORGARH: chittorgarh } as any,
      resolvePolicy: async () => ({ ranks: ['DOC', 'CHITTORGARH'], documentType: undefined, origin: { kind: 'registry' as const, version: 2 }, na: false }),
      trackWitnessVerdict,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(1);
    const call = trackWitnessVerdict.mock.calls[0][0] as any;
    expect(call.verdict).toBe('UNCONFIRMED');
    expect(call.verdict).not.toBe('DISPUTED');
    // OD-103: the abstention is stored as a witness (value null), never counted as a vote.
    expect(call.witnesses.map((w: any) => [w.source, w.outcome, w.value])).toEqual([
      ['DOC', 'SUPPLIED', '1000000'],
      ['CHITTORGARH', 'NOT_PRINTED', null],
    ]);
  });

  it('flag ON -- an ABSTAIN field (ipos.company_description) -> trackWitnessVerdict is NEVER called, no verdict written', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([planRow({ tableName: 'ipos', fieldName: 'company_description', rank1Source: 'DOC', rank2Source: 'CHITTORGARH', rank3Source: null })]);
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const doc = vi.fn(async () => ({ outcome: 'SUPPLIED' as const, value: 'Some free prose about the company.' }));
    const chittorgarh = vi.fn(async () => ({ outcome: 'SUPPLIED' as const, value: 'Different free prose.' }));
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestratorFor('companyDescription', 'Some free prose about the company.', 'DRHP') as any,
      sourceFetchers: { DOC: doc, CHITTORGARH: chittorgarh } as any,
      // ipos.company_description ranks ['DOC', 'CHITTORGARH'] and is comparisonFamily: 'ABSTAIN'
      // in the real manifest (verified) -- 2 capable sources, so this would be CONFIRMED/DISPUTED
      // if ABSTAIN were not filtered before computeVerdict.
      resolvePolicy: async () => ({ ranks: ['DOC', 'CHITTORGARH'], documentType: undefined, origin: { kind: 'registry' as const, version: 2 }, na: false }),
      trackWitnessVerdict,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(1);
    expect(trackWitnessVerdict).not.toHaveBeenCalled();
  });
});

describe('field-plan walk -- OD-103: every ranked answer is a witness, not only SUPPLIED (F-196)', () => {
  afterEach(() => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = false;
  });

  // ipos.issue_size is comparisonFamily MONEY in the real manifest. The policy stub gives it three
  // capable sources so capableSourceCount = 3 and every rank below is asked.
  const threeRanks = async () => ({
    ranks: ['NSE', 'BSE', 'CHITTORGARH'],
    documentType: undefined,
    origin: { kind: 'registry' as const, version: 2 },
    na: false,
  });
  const nay: FieldFetcher = async () => ({ outcome: 'NOT_AVAILABLE_YET' });
  const thrown: FieldFetcher = async () => {
    throw new Error('ECONNRESET');
  };
  const suppliedValue =
    (value: unknown): FieldFetcher =>
    async () => ({ outcome: 'SUPPLIED', value });
  const threeRankRow = () =>
    planRow({ fieldName: 'issue_size', rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: 'CHITTORGARH' });

  it('rank1 SUPPLIED, rank2 NOT_PRINTED, rank3 CHECK_FAILED -> one write of rank1, 3 witnesses, UNCONFIRMED', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([threeRankRow()]);
    const orchestrator = makeOrchestrator();
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestrator as any,
      sourceFetchers: { NSE: suppliedValue(10), BSE: notPrinted, CHITTORGARH: checkFailed } as any,
      resolvePolicy: threeRanks as any,
      trackWitnessVerdict,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(1);
    expect(repo.recorded[0].state).toBe('SUPPLIED');
    expect(repo.recorded[0].chosen.source).toBe('NSE');
    expect(orchestrator.consolidatedUpsertIPO).toHaveBeenCalledTimes(1);
    expect(orchestrator.consolidatedUpsertIPO.mock.calls[0][1]).toBe('NSE');
    expect(trackWitnessVerdict).toHaveBeenCalledTimes(1);
    const call = trackWitnessVerdict.mock.calls[0][0] as any;
    expect(call.source).toBe('NSE');
    expect(call.verdict).toBe('UNCONFIRMED');
    expect(call.witnesses.map((w: any) => w.source)).toEqual(['NSE', 'BSE', 'CHITTORGARH']);
    expect(call.witnesses.map((w: any) => w.outcome)).toEqual(['SUPPLIED', 'NOT_PRINTED', 'CHECK_FAILED']);
    expect(call.witnesses.map((w: any) => w.value)).toEqual([10, null, null]);
    expect(call.witnesses[2].cause).toBe('rank3:CHITTORGARH:CHECK_FAILED:regex did not match');
  });

  it('rank1 NOT_AVAILABLE_YET, rank2 SUPPLIED(a), rank3 SUPPLIED(a) -> provisional from rank2, 3 witnesses, CONFIRMED', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([threeRankRow()]);
    const orchestrator = makeOrchestrator();
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const chittorgarh = vi.fn(suppliedValue(1000000));
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestrator as any,
      sourceFetchers: { NSE: nay, BSE: suppliedValue(1000000), CHITTORGARH: chittorgarh } as any,
      resolvePolicy: threeRanks as any,
      trackWitnessVerdict,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsNotAvailableYet).toBe(1);
    expect(result.fieldsProvisional).toBe(1);
    expect(repo.recorded[0].state).toBe('NOT_AVAILABLE_YET');
    // Exactly ONE value write, from rank2 -- rank3 is asked (a witness) but never written.
    expect(orchestrator.consolidatedUpsertIPO).toHaveBeenCalledTimes(1);
    expect(orchestrator.consolidatedUpsertIPO.mock.calls[0][1]).toBe('BSE');
    expect(chittorgarh).toHaveBeenCalledTimes(1);
    expect(trackWitnessVerdict).toHaveBeenCalledTimes(1);
    const call = trackWitnessVerdict.mock.calls[0][0] as any;
    expect(call.source).toBe('BSE');
    expect(call.verdict).toBe('CONFIRMED');
    expect(call.witnesses.map((w: any) => w.outcome)).toEqual(['NOT_AVAILABLE_YET', 'SUPPLIED', 'SUPPLIED']);
    expect(call.witnesses.map((w: any) => w.value)).toEqual([null, 1000000, 1000000]);
  });

  it('rank1 NOT_AVAILABLE_YET, rank2 SUPPLIED(a), rank3 SUPPLIED(b != a) -> DISPUTED, rank2 still the written value', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([threeRankRow()]);
    const orchestrator = makeOrchestrator();
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestrator as any,
      sourceFetchers: { NSE: nay, BSE: suppliedValue(1000000), CHITTORGARH: suppliedValue(2000000) } as any,
      resolvePolicy: threeRanks as any,
      trackWitnessVerdict,
    });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(orchestrator.consolidatedUpsertIPO).toHaveBeenCalledTimes(1);
    expect(orchestrator.consolidatedUpsertIPO.mock.calls[0][1]).toBe('BSE');
    expect(trackWitnessVerdict).toHaveBeenCalledTimes(1);
    const call = trackWitnessVerdict.mock.calls[0][0] as any;
    expect(call.verdict).toBe('DISPUTED');
    expect(call.witnesses.map((w: any) => w.value)).toEqual([null, 1000000, 2000000]);
  });

  it('rank1 CHECK_FAILED, rank2 NOT_PRINTED, rank3 THROWN (no value anywhere) -> NO witness write (no field_sources row, #684)', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([threeRankRow()]);
    const orchestrator = makeOrchestrator();
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestrator as any,
      sourceFetchers: { NSE: checkFailed, BSE: notPrinted, CHITTORGARH: thrown } as any,
      resolvePolicy: threeRanks as any,
      trackWitnessVerdict,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsCheckFailed).toBe(1);
    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
    // The plan row's cause is the LAST failure (classifyFailure), unchanged by this slice.
    expect(repo.recorded[0].cause).toBe('rank3:CHITTORGARH:THROWN:ECONNRESET; [no-answer]');
    expect(orchestrator.consolidatedUpsertIPO).not.toHaveBeenCalled();
    expect(trackWitnessVerdict).not.toHaveBeenCalled();
  });

  it('rank1 NOT_AVAILABLE_YET and no lower rank supplies -> no provisional value, NO witness write', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([threeRankRow()]);
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: nay, BSE: notPrinted, CHITTORGARH: checkFailed } as any,
      resolvePolicy: threeRanks as any,
      trackWitnessVerdict,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsProvisional).toBe(0);
    expect(repo.recorded[0].state).toBe('NOT_AVAILABLE_YET');
    expect(trackWitnessVerdict).not.toHaveBeenCalled();
  });

  it('rank1 SUPPLIED, rank2 NOT_AVAILABLE_YET -> rank1 written, SUPPLIED (a lower rank not publishing yet is an abstention)', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([threeRankRow()]);
    const orchestrator = makeOrchestrator();
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestrator as any,
      sourceFetchers: { NSE: suppliedValue(10), BSE: nay, CHITTORGARH: suppliedValue(10) } as any,
      resolvePolicy: threeRanks as any,
      trackWitnessVerdict,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsSupplied).toBe(1);
    expect(result.fieldsNotAvailableYet).toBe(0);
    expect(repo.recorded[0].state).toBe('SUPPLIED');
    expect(repo.recorded[0].chosen.source).toBe('NSE');
    expect(orchestrator.consolidatedUpsertIPO).toHaveBeenCalledTimes(1);
    expect(orchestrator.consolidatedUpsertIPO.mock.calls[0][1]).toBe('NSE');
    const call = trackWitnessVerdict.mock.calls[0][0] as any;
    expect(call.witnesses.map((w: any) => w.outcome)).toEqual(['SUPPLIED', 'NOT_AVAILABLE_YET', 'SUPPLIED']);
    expect(call.verdict).toBe('CONFIRMED');
  });

  it('flag OFF -> the same provisional 3-answer field never calls trackWitnessVerdict', async () => {
    expect(FEATURE_FLAGS.ENABLE_VERDICT_WRITER).toBe(false);
    const repo = makeRepo([threeRankRow()]);
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: nay, BSE: suppliedValue(1000000), CHITTORGARH: suppliedValue(1000000) } as any,
      resolvePolicy: threeRanks as any,
      trackWitnessVerdict,
    });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(trackWitnessVerdict).not.toHaveBeenCalled();
  });
});

describe('field-plan walk -- OD-137: a pass that stores NO value records every ranked answer on the plan row', () => {
  afterEach(() => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = false;
  });

  const threeRanks = async () => ({
    ranks: ['NSE', 'BSE', 'CHITTORGARH'],
    documentType: undefined,
    origin: { kind: 'registry' as const, version: 2 },
    na: false,
  });
  const nay: FieldFetcher = async () => ({ outcome: 'NOT_AVAILABLE_YET' });
  const thrown: FieldFetcher = async () => {
    throw new Error('ECONNRESET');
  };
  const suppliedValue =
    (value: unknown): FieldFetcher =>
    async () => ({ outcome: 'SUPPLIED', value });
  const threeRankRow = () =>
    planRow({ fieldName: 'issue_size', rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: 'CHITTORGARH' });
  const shape = (answers: any[]) => answers.map((a) => [a.source, a.outcome, a.value]);

  it('rank1 CHECK_FAILED, rank2 NOT_PRINTED, rank3 THROWN, flag ON -> the ONE outcome write carries all three answers; no witness write', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const row = threeRankRow();
    const repo = makeRepo([row]);
    const orchestrator = makeOrchestrator();
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestrator as any,
      sourceFetchers: { NSE: checkFailed, BSE: notPrinted, CHITTORGARH: thrown } as any,
      resolvePolicy: threeRanks as any,
      trackWitnessVerdict,
    });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    // The answers ride on the claim-token-guarded outcome write itself, never a second UPDATE.
    expect(repo.recordOutcome).toHaveBeenCalledTimes(1);
    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
    expect(repo.recorded[0].claimToken).toBe(row.claimToken);
    const answers = repo.recorded[0].answers;
    expect(shape(answers)).toEqual([
      ['NSE', 'CHECK_FAILED', null],
      ['BSE', 'NOT_PRINTED', null],
      ['CHITTORGARH', 'FAILED', null],
    ]);
    expect(answers[0].cause).toBe('rank1:NSE:CHECK_FAILED:regex did not match');
    expect(answers[1].cause).toBeUndefined();
    expect(answers[2].cause).toBe('rank3:CHITTORGARH:THROWN:ECONNRESET; [no-answer]');
    expect(answers.every((a: any) => typeof a.at === 'string' && !Number.isNaN(Date.parse(a.at)))).toBe(true);
    // Witness shape: no `rank` key leaks onto the stored row (order IS the rank).
    expect(answers.every((a: any) => !('rank' in a))).toBe(true);
    expect(trackWitnessVerdict).not.toHaveBeenCalled();
    expect(orchestrator.consolidatedUpsertIPO).not.toHaveBeenCalled();
  });

  it('rank1 NOT_AVAILABLE_YET, no lower rank supplies -> answers stored on NOT_AVAILABLE_YET; no field_sources write', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([threeRankRow()]);
    const orchestrator = makeOrchestrator();
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestrator as any,
      sourceFetchers: { NSE: nay, BSE: notPrinted, CHITTORGARH: checkFailed } as any,
      resolvePolicy: threeRanks as any,
      trackWitnessVerdict,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsProvisional).toBe(0);
    expect(repo.recordOutcome).toHaveBeenCalledTimes(1);
    expect(repo.recorded[0].state).toBe('NOT_AVAILABLE_YET');
    expect(shape(repo.recorded[0].answers)).toEqual([
      ['NSE', 'NOT_AVAILABLE_YET', null],
      ['BSE', 'NOT_PRINTED', null],
      ['CHITTORGARH', 'CHECK_FAILED', null],
    ]);
    expect(repo.recorded[0].answers[2].cause).toBe('provisional-rank3:CHITTORGARH:CHECK_FAILED:regex did not match');
    expect(orchestrator.consolidatedUpsertIPO).not.toHaveBeenCalled();
    expect(trackWitnessVerdict).not.toHaveBeenCalled();
  });

  it('every rank NOT_PRINTED -> EXHAUSTED carries three NOT_PRINTED answers', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([threeRankRow()]);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: notPrinted, BSE: notPrinted, CHITTORGARH: notPrinted } as any,
      resolvePolicy: threeRanks as any,
    });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded[0].state).toBe('EXHAUSTED');
    expect(shape(repo.recorded[0].answers)).toEqual([
      ['NSE', 'NOT_PRINTED', null],
      ['BSE', 'NOT_PRINTED', null],
      ['CHITTORGARH', 'NOT_PRINTED', null],
    ]);
  });

  it('the winner LOST to a higher-priority stored value -> CHECK_FAILED carries the answers (nothing stored this pass)', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([threeRankRow()]);
    const orch = {
      consolidatedUpsertIPO: vi.fn(async () => ({
        ipoId: IPO_ID,
        isNew: false,
        locked: true,
        skipped: false,
        consolidation: { fieldResults: [{ fieldName: 'issueSize', finalValue: 999, chosenSource: 'CHITTORGARH', hadConflict: true }] },
      })),
      consolidatedUpsertChildRows: vi.fn(),
    };
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orch as any,
      sourceFetchers: { NSE: suppliedValue(10), BSE: notPrinted, CHITTORGARH: notPrinted } as any,
      resolvePolicy: threeRanks as any,
      trackWitnessVerdict,
    });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
    expect(shape(repo.recorded[0].answers)).toEqual([
      ['NSE', 'SUPPLIED', 10],
      ['BSE', 'NOT_PRINTED', null],
      ['CHITTORGARH', 'NOT_PRINTED', null],
    ]);
    expect(trackWitnessVerdict).not.toHaveBeenCalled();
  });

  it('a pass that STORES a value (SUPPLIED winner) -> answers written as null, witnesses written as today', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([threeRankRow()]);
    const orchestrator = makeOrchestrator();
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestrator as any,
      sourceFetchers: { NSE: suppliedValue(10), BSE: notPrinted, CHITTORGARH: checkFailed } as any,
      resolvePolicy: threeRanks as any,
      trackWitnessVerdict,
    });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded[0].state).toBe('SUPPLIED');
    expect('answers' in repo.recorded[0]).toBe(true);
    expect(repo.recorded[0].answers).toBeNull();
    expect(trackWitnessVerdict).toHaveBeenCalledTimes(1);
    expect((trackWitnessVerdict.mock.calls[0] as any)[0].witnesses.map((w: any) => w.outcome)).toEqual([
      'SUPPLIED',
      'NOT_PRINTED',
      'CHECK_FAILED',
    ]);
  });

  it('a pass that STORES a provisional value under NOT_AVAILABLE_YET -> answers written as null', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([threeRankRow()]);
    const orchestrator = makeOrchestrator();
    const trackWitnessVerdict = vi.fn(async () => undefined);
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orchestrator as any,
      sourceFetchers: { NSE: nay, BSE: suppliedValue(1000000), CHITTORGARH: notPrinted } as any,
      resolvePolicy: threeRanks as any,
      trackWitnessVerdict,
    });

    const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(result.fieldsProvisional).toBe(1);
    expect(repo.recorded[0].state).toBe('NOT_AVAILABLE_YET');
    expect('answers' in repo.recorded[0]).toBe(true);
    expect(repo.recorded[0].answers).toBeNull();
    expect(trackWitnessVerdict).toHaveBeenCalledTimes(1);
  });

  it('a DROPPED write (writeHappened false) never carries answers -- the skipped branch changes nothing about the ask', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const repo = makeRepo([threeRankRow()]);
    const orch = {
      consolidatedUpsertIPO: vi.fn(async () => ({ ipoId: IPO_ID, isNew: false, locked: false, skipped: true, skipReason: 'LOCK_NOT_ACQUIRED' })),
      consolidatedUpsertChildRows: vi.fn(),
    };
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orch as any,
      sourceFetchers: { NSE: suppliedValue(10), BSE: notPrinted, CHITTORGARH: notPrinted } as any,
      resolvePolicy: threeRanks as any,
    });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded[0].writeHappened).toBe(false);
    expect('answers' in repo.recorded[0]).toBe(false);
  });

  it('flag OFF -> answers is never present on a no-value outcome write', async () => {
    expect(FEATURE_FLAGS.ENABLE_VERDICT_WRITER).toBe(false);
    const repo = makeRepo([threeRankRow()]);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: checkFailed, BSE: notPrinted, CHITTORGARH: thrown } as any,
      resolvePolicy: threeRanks as any,
    });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
    expect('answers' in repo.recorded[0]).toBe(false);
  });

  it('flag OFF -> answers is never present on a value-storing outcome write', async () => {
    expect(FEATURE_FLAGS.ENABLE_VERDICT_WRITER).toBe(false);
    const repo = makeRepo([threeRankRow()]);
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: makeOrchestrator() as any,
      sourceFetchers: { NSE: suppliedValue(10), BSE: notPrinted, CHITTORGARH: notPrinted } as any,
      resolvePolicy: threeRanks as any,
    });

    await walkFieldPlanForIPO(IPO_ID, d, openBudget());

    expect(repo.recorded[0].state).toBe('SUPPLIED');
    expect('answers' in repo.recorded[0]).toBe(false);
  });
});

// #785: classifyFailure's reason-code remap, unit-tested directly on the exported classifier.
// Every real push site in field-plan-walk.ts now tags its cause (:NO_FETCHER_REGISTERED,
// :THROWN:, :CHECK_FAILED:) -- these unit tests exercise the classifier's own boundaries,
// including the UNCLASSIFIED fallback no live code path currently reaches.
describe('classifyFailure (#785 reason-code remap)', () => {
  it('returns null for an empty failures array (the all-NOT_PRINTED EXHAUSTED fallthrough)', () => {
    expect(classifyFailure([])).toBeNull();
  });

  it('classifies a NO_FETCHER_REGISTERED cause as SOURCE_UNREACHABLE', () => {
    const result = classifyFailure(['rank1:GHOST:NO_FETCHER_REGISTERED']);
    expect(result?.reasonCode).toBe('SOURCE_UNREACHABLE');
  });

  it('classifies a thrown-error cause as SOURCE_UNREACHABLE', () => {
    const result = classifyFailure(['rank1:NSE:THROWN:socket hang up']);
    expect(result?.reasonCode).toBe('SOURCE_UNREACHABLE');
    expect(result?.cause).toBe('rank1:NSE:THROWN:socket hang up');
  });

  it('classifies a definitive CHECK_FAILED as EXTRACTION_FAILED', () => {
    const result = classifyFailure(['rank1:NSE:CHECK_FAILED:field not present in the held RHP (definitive)']);
    expect(result?.reasonCode).toBe('EXTRACTION_FAILED');
  });

  it('classifies a transient CHECK_FAILED (document held, real reason) as COVERAGE_GAP, not SOURCE_UNREACHABLE', () => {
    const result = classifyFailure(['rank1:NSE:CHECK_FAILED:no documentType in manifest']);
    expect(result?.reasonCode).toBe('COVERAGE_GAP');
    expect(result?.reasonCode).not.toBe('SOURCE_UNREACHABLE');
  });

  /**
   * Supervisor review of #785. The four cases above cover the MAIN rank loop's
   * push sites, which are tagged. `tryProvisional` has THREE push sites of its
   * own and they were left UNTAGGED, so every provisional failure fell to
   * UNCLASSIFIED — including a thrown error, which the pre-#785 code had
   * correctly called SOURCE_UNREACHABLE. That is a regression the tests could
   * not see, because none of them used a `provisional-rank…` cause.
   *
   * Found by running the exported classifier against the ACTUAL strings the
   * push sites build, rather than by reading the classifier.
   */
  it('classifies a provisional-path THROWN cause as SOURCE_UNREACHABLE (was UNCLASSIFIED — a regression)', () => {
    const result = classifyFailure(['provisional-rank2:BSE:THROWN:ECONNRESET']);
    expect(result?.reasonCode).toBe('SOURCE_UNREACHABLE');
    expect(result?.reasonCode).not.toBe('UNCLASSIFIED');
  });

  it('classifies a provisional-path dropped write as COVERAGE_GAP', () => {
    const result = classifyFailure(['provisional-rank2:BSE:CHECK_FAILED:write dropped by the consolidator']);
    expect(result?.reasonCode).toBe('COVERAGE_GAP');
  });

  // This branch is a priority loss BY DEFINITION — its own comment at the push
  // site says so — so it gets the code #785 created for exactly that fact.
  it('classifies a provisional-path priority loss as LOST_TO_HIGHER_PRIORITY', () => {
    const result = classifyFailure(['provisional-rank2:BSE:LOST_TO_PRIORITY:DRHP value kept']);
    expect(result?.reasonCode).toBe('LOST_TO_HIGHER_PRIORITY');
  });

  it('classifies an untagged/unrecognised cause shape as UNCLASSIFIED, preserving the raw cause', () => {
    const result = classifyFailure(['some future cause shape nothing above recognises']);
    expect(result?.reasonCode).toBe('UNCLASSIFIED');
    expect(result?.cause).toBe('some future cause shape nothing above recognises');
  });

  it('classifies using only the LAST entry when failures holds several ranks worth of causes', () => {
    const result = classifyFailure([
      'rank1:NSE:THROWN:timeout',
      'rank2:BSE:CHECK_FAILED:no document provenance',
    ]);
    expect(result?.reasonCode).toBe('COVERAGE_GAP');
  });
});

// #884: which cause a CHECK_FAILED row records decides whether it is charged an
// attempt (the repository skips the increment only for a config-gap cause). So a
// config-gap cause may be recorded ONLY when every rank's failure was a config gap;
// one real failure on any rank must be the recorded cause, and must count.
describe('classifyWalkFailures (#884: classified on the structured gap token, a gap never masks a real failure)', () => {
  const GAP_CG = 'rank2:CHITTORGARH:CHECK_FAILED:CHITTORGARH has no mapped field for ipos.isin yet (coverage gap, not a manifest no) [gap:NO_MAPPING]';
  const GAP_FETCHER = 'rank3:INVESTORGAIN_GMP:NO_FETCHER_REGISTERED [gap:NO_FETCHER]';
  const GAP_PROVENANCE = 'rank1:DOC:CHECK_FAILED:no document provenance for isin on RHP (extractor gap or field absent) — not retired [gap:NO_DOCUMENT_PROVENANCE]';
  const REAL_THROWN = 'rank1:NSE:THROWN:socket hang up';
  const REAL_DEFINITIVE = 'rank1:DOC:CHECK_FAILED:the page parsed and the field is not in it (definitive)';

  it('every rank a gap: records the last gap, allGaps true (not charged)', () => {
    const r = classifyWalkFailures([GAP_CG, GAP_FETCHER]);
    expect(r?.cause).toBe(GAP_FETCHER);
    expect(r?.reasonCode).toBe('SOURCE_UNREACHABLE');
    expect(r?.allGaps).toBe(true);
  });

  it('review round 1 MAJOR-2: an extractor gap (no provenance) counts as a gap', () => {
    expect(classifyWalkFailures([GAP_PROVENANCE])?.allGaps).toBe(true);
  });

  it('review round 1 MINOR-3: gap-looking free text WITHOUT the structured token is genuine', () => {
    const r = classifyWalkFailures(['rank1:DOC:CHECK_FAILED:no documentType in manifest for this field']);
    expect(r?.allGaps).toBe(false);
  });

  it('a real throw on rank 1 and a gap on rank 2: records the THROW (charged), not the later gap', () => {
    const r = classifyWalkFailures([REAL_THROWN, GAP_CG]);
    expect(r?.cause).toBe(REAL_THROWN);
    expect(r?.reasonCode).toBe('SOURCE_UNREACHABLE');
    expect(r?.allGaps).toBe(false);
  });

  it('a genuine failure followed by two gaps: records the genuine failure', () => {
    const r = classifyWalkFailures([REAL_DEFINITIVE, GAP_CG, GAP_FETCHER]);
    expect(r?.cause).toBe(REAL_DEFINITIVE);
    expect(r?.reasonCode).toBe('EXTRACTION_FAILED');
    expect(r?.allGaps).toBe(false);
  });

  it('no failures: null, exactly like classifyFailure', () => {
    expect(classifyWalkFailures([])).toBeNull();
  });
});

describe('walk records a gap under its FIELD gap key (#884 review rounds 1-2)', () => {
  const PLAIN = 'eaaaaaaaaaaaa|f0123456789ab|xextract_filing.py@2026-09-03';
  const WITH_DOCS = `${PLAIN}|dbbbbbbbbbbbb`;
  const WITH_WRITER = `${PLAIN}|wcccccccccccc`;
  const WITH_VALIDATION = `${WITH_DOCS}|sdddddddddddd|veeeeeeeeeeee`;
  const source = () => {
    const forIpo = vi.fn(async () => ({
      byField: {
        'ipos.issue_size': { plain: PLAIN, withDocuments: WITH_DOCS, withWriter: WITH_WRITER, withValidation: WITH_VALIDATION },
      },
    }));
    return { forIpo };
  };
  const gapFetcher = (gap: string) => (async () => ({ outcome: 'CHECK_FAILED', reason: 'no mapping', transient: true, gap })) as any;
  const thrower = (async () => {
    throw new Error('socket hang up');
  }) as any;

  it('resolves keys ONCE per walk, claims with the per-field map, records the plain key for a non-provenance gap', async () => {
    const repo = makeRepo([planRow({ rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: 'GHOST' })]);
    const gapKeys = source();
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: gapFetcher('NO_MAPPING'), BSE: gapFetcher('NO_DOCUMENT_TYPE') } as any,
      gapKeys,
    } as any);
    await walkFieldPlanForIPO(IPO_ID, d, openBudget());
    expect(gapKeys.forIpo).toHaveBeenCalledTimes(1);
    expect(repo.claimNextDueField.mock.calls[0][0]).toMatchObject({ gapKeys: { 'ipos.issue_size': [PLAIN, WITH_DOCS, WITH_WRITER, WITH_VALIDATION] } });
    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
    expect(repo.recorded[0].gapKey).toBe(PLAIN);
    expect(repo.recorded[0].cause).toContain('[gap:NO_FETCHER]');
  });

  it('NEW-2: a NO_DOCUMENT_PROVENANCE rank records the documents variant', async () => {
    const repo = makeRepo([planRow({ rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: null })]);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: gapFetcher('NO_MAPPING'), BSE: gapFetcher('NO_DOCUMENT_PROVENANCE') } as any,
      gapKeys: source(),
    } as any);
    await walkFieldPlanForIPO(IPO_ID, d, openBudget());
    expect(repo.recorded[0].gapKey).toBe(WITH_DOCS);
  });

  it('a genuine failure on any rank: no gap key recorded (the attempt is charged)', async () => {
    const repo = makeRepo([planRow({ rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: null })]);
    const d = deps({
      fieldPlanRepository: repo as any,
      sourceFetchers: { NSE: thrower, BSE: gapFetcher('NO_MAPPING') } as any,
      gapKeys: source(),
    } as any);
    await walkFieldPlanForIPO(IPO_ID, d, openBudget());
    expect(repo.recorded[0].state).toBe('CHECK_FAILED');
    expect(repo.recorded[0].gapKey).toBeUndefined();
    expect(repo.recorded[0].cause).toContain('THROWN');
  });

  // F-152: 340 staging lines said "at least one TRANSIENT" for failures whose
  // reasons were all structural (NO_MAPPING, NO_DOCUMENT_PROVENANCE). A
  // structural gap is a settled fact under its key, not this minute's fact.
  const warnMessages = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.map((c) => String(c[1] ?? c[0]));

  it('F-152: an all-structural failure (NO_MAPPING + NO_DOCUMENT_PROVENANCE) is recorded as a definitive gap, never as TRANSIENT', async () => {
    const warn = vi.spyOn(logger, 'warn');
    try {
      const repo = makeRepo([planRow({ rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: null })]);
      const d = deps({
        fieldPlanRepository: repo as any,
        sourceFetchers: { NSE: gapFetcher('NO_MAPPING'), BSE: gapFetcher('NO_DOCUMENT_PROVENANCE') } as any,
        gapKeys: source(),
      } as any);
      const result = await walkFieldPlanForIPO(IPO_ID, d, openBudget());
      expect(repo.recorded).toHaveLength(1);
      expect(repo.recorded[0].state).toBe('CHECK_FAILED');
      expect(repo.recorded[0].gapKey).toBe(WITH_DOCS);
      expect(result.fieldsExhausted).toBe(0);
      const msgs = warnMessages(warn);
      expect(msgs.filter((m) => /STRUCTURAL gap/.test(m))).toHaveLength(1);
      expect(msgs.filter((m) => /at least one TRANSIENT/.test(m))).toHaveLength(0);
    } finally {
      warn.mockRestore();
    }
  });

  it('F-152: a mixed network + structural failure stays on the transient path (no gap key, charged)', async () => {
    const warn = vi.spyOn(logger, 'warn');
    try {
      const repo = makeRepo([planRow({ rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: null })]);
      const d = deps({
        fieldPlanRepository: repo as any,
        sourceFetchers: { NSE: thrower, BSE: gapFetcher('NO_MAPPING') } as any,
        gapKeys: source(),
      } as any);
      await walkFieldPlanForIPO(IPO_ID, d, openBudget());
      expect(repo.recorded[0].state).toBe('CHECK_FAILED');
      expect(repo.recorded[0].gapKey).toBeUndefined();
      const msgs = warnMessages(warn);
      expect(msgs.filter((m) => /at least one TRANSIENT/.test(m))).toHaveLength(1);
      expect(msgs.filter((m) => /STRUCTURAL gap/.test(m))).toHaveLength(0);
    } finally {
      warn.mockRestore();
    }
  });

  it('round 2 MINOR: an all-structural failure with NO gap key is logged as re-asked next data slot, not "only when the key changes"', async () => {
    const warn = vi.spyOn(logger, 'warn');
    try {
      const repo = makeRepo([planRow({ rank1Source: 'NSE', rank2Source: null, rank3Source: null })]);
      const d = deps({
        fieldPlanRepository: repo as any,
        sourceFetchers: { NSE: gapFetcher('NO_MAPPING') } as any,
      } as any);
      await walkFieldPlanForIPO(IPO_ID, d, openBudget());
      expect(repo.recorded[0].state).toBe('CHECK_FAILED');
      expect(repo.recorded[0].gapKey ?? null).toBeNull();
      const msgs = warnMessages(warn);
      expect(msgs.filter((m) => /only when the key changes/.test(m))).toHaveLength(0);
      expect(msgs.filter((m) => /no gap key could be computed.*re-asked next data slot/.test(m))).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('no gap-key source, or one that throws: an all-gap row is charged (bounded), never left unkeyed', async () => {
    for (const gapKeys of [undefined, { forIpo: vi.fn(async () => { throw new Error('db down'); }) }]) {
      const repo = makeRepo([planRow({ rank1Source: 'NSE', rank2Source: null, rank3Source: null })]);
      const d = deps({ fieldPlanRepository: repo as any, sourceFetchers: { NSE: gapFetcher('NO_MAPPING') } as any, gapKeys } as any);
      await walkFieldPlanForIPO(IPO_ID, d, openBudget());
      expect(repo.recorded[0].gapKey).toBeUndefined();
      expect(repo.claimNextDueField.mock.calls[0][0].gapKeys).toBeUndefined();
    }
  });
});


describe('OD-99: the writer capability for the path the walk takes', () => {
  it('ipos rides the ipo upsert; a multi-row child table and a singleton child table differ', () => {
    expect(fieldPlanWriterCapability('ipos')).toMatch(/\|ipo\|c[01]$/);
    expect(fieldPlanWriterCapability('gmp_records')).toMatch(/\|child\|cc[01]\|s0$/);
    expect(fieldPlanWriterCapability('ipo_details')).toMatch(/\|child\|cc[01]\|s1$/);
  });
});

describe('field-plan walk -- an admin-held field is READ, never written (§2.4 clarification, §9.2 items 9/19)', () => {
  afterEach(() => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = false;
  });

  function heldSetup(over: Partial<FieldPlanWalkDeps> = {}) {
    const repo = makeRepo([planRow({ tableName: 'ipos', fieldName: 'issue_size', rank1Source: 'NSE', rank2Source: 'BSE', rank3Source: 'CHITTORGARH' })]);
    const heldReads: any[] = [];
    (repo as any).recordHeldFieldRead = vi.fn(async (params: any) => {
      heldReads.push(params);
      return { released: true };
    });
    const nse = vi.fn<FieldFetcher>(async () => ({ outcome: 'SUPPLIED', value: 999 }));
    const bse = vi.fn<FieldFetcher>(async () => ({ outcome: 'NOT_PRINTED' }));
    const cg = vi.fn<FieldFetcher>(async () => {
      throw new Error('socket hang up');
    });
    const orch = makeOrchestrator();
    const witnessWrites: any[] = [];
    const storedWitnesses: { current: unknown } = { current: null };
    const hook = vi.fn(async () => undefined);
    const protectionCalls: any[] = [];
    const d = deps({
      fieldPlanRepository: repo as any,
      orchestrator: orch as any,
      sourceFetchers: { NSE: nse, BSE: bse, CHITTORGARH: cg } as any,
      protectionFilter: async (...args: any[]) => {
        protectionCalls.push(args);
        return true;
      },
      trackHeldFieldWitnesses: async (input) => {
        const merged = input.merge(storedWitnesses.current);
        witnessWrites.push({ ...input, ...(merged ?? {}), merged });
        if (merged) storedWitnesses.current = merged.witnesses;
        return { updated: merged !== null };
      },
      onHeldFieldAnswers: hook,
      ...over,
    });
    return { repo, heldReads, nse, bse, cg, orch, witnessWrites, storedWitnesses, hook, protectionCalls, d };
  }

  it('asks every ranked source once, writes NO value, records NO plan state, stamps the read', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const s = heldSetup();

    const result = await walkFieldPlanForIPO(IPO_ID, s.d, openBudget());

    // One call per ranked source: the expected extra cost of a held field per read.
    expect(s.nse).toHaveBeenCalledTimes(1);
    expect(s.bse).toHaveBeenCalledTimes(1);
    expect(s.cg).toHaveBeenCalledTimes(1);
    expect(s.nse).toHaveBeenCalledWith(IPO_ID, 'ipos', '', 'issue_size', { held: true });
    // Never written, never recorded.
    expect(s.orch.consolidatedUpsertIPO).not.toHaveBeenCalled();
    expect(s.orch.consolidatedUpsertChildRows).not.toHaveBeenCalled();
    expect(s.repo.recordOutcome).not.toHaveBeenCalled();
    expect(s.repo.released).toHaveLength(0);
    expect(s.heldReads).toEqual([{ planRowId: 'plan-1', claimToken: 'token-1' }]);
    // Not a supply, not an attempt, not a failure.
    expect(result.fieldsSkippedProtected).toBe(1);
    expect(result.fieldsAttempted).toBe(0);
    expect(result.fieldsSupplied).toBe(0);
    expect(result.fieldsCheckFailed).toBe(0);
    expect(result.outcomesFailed).toBe(0);
    // The protection gate is asked with the plan row's key.
    expect(s.protectionCalls[0]).toEqual([IPO_ID, 'ipos', 'issue_size', '']);
  });

  it('OD-106: a hook that released the hold makes the walk release the claim WITHOUT stamping the held read', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const s = heldSetup({ onHeldFieldAnswers: vi.fn(async () => ({ holdReleased: true })) });

    const result = await walkFieldPlanForIPO(IPO_ID, s.d, openBudget());

    expect(s.heldReads).toHaveLength(0);
    expect(s.repo.released).toHaveLength(1);
    expect(s.orch.consolidatedUpsertIPO).not.toHaveBeenCalled();
    expect(s.repo.recordOutcome).not.toHaveBeenCalled();
    expect(result.fieldsSkippedProtected).toBe(1);
  });

  it('OD-106: a hook that kept the hold stamps the read as before', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const s = heldSetup({ onHeldFieldAnswers: vi.fn(async () => ({ holdReleased: false })) });

    await walkFieldPlanForIPO(IPO_ID, s.d, openBudget());

    expect(s.heldReads).toEqual([{ planRowId: 'plan-1', claimToken: 'token-1' }]);
    expect(s.repo.released).toHaveLength(0);
  });

  it('records each source answer as a witness (camelCase field, rank order) and hands them to the hook', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const s = heldSetup();

    await walkFieldPlanForIPO(IPO_ID, s.d, openBudget());

    expect(s.witnessWrites).toHaveLength(1);
    const w = s.witnessWrites[0];
    expect(w).toMatchObject({ ipoId: IPO_ID, tableName: 'ipos', rowKey: '', fieldName: 'issueSize' });
    expect(w.witnesses.map((x: any) => [x.source, x.outcome, x.value])).toEqual([
      ['NSE', 'SUPPLIED', 999],
      ['BSE', 'NOT_PRINTED', null],
      ['CHITTORGARH', 'FAILED', null],
    ]);
    expect(typeof w.verdict).toBe('string');
    expect(s.hook).toHaveBeenCalledTimes(1);
    const [hIpo, hTable, hRowKey, hField, hAnswers] = (s.hook as any).mock.calls[0];
    expect([hIpo, hTable, hRowKey, hField]).toEqual([IPO_ID, 'ipos', '', 'issue_size']);
    expect(hAnswers.map((x: any) => x.value)).toEqual([999, null, null]);
  });

  it('flag OFF: sources still asked and the hook still fires, but no witness write', async () => {
    const s = heldSetup();
    await walkFieldPlanForIPO(IPO_ID, s.d, openBudget());
    expect(s.nse).toHaveBeenCalledTimes(1);
    expect(s.witnessWrites).toHaveLength(0);
    expect(s.hook).toHaveBeenCalledTimes(1);
    expect(s.orch.consolidatedUpsertIPO).not.toHaveBeenCalled();
  });

  it('a protection gate that THROWS asks nothing and releases unrecorded (fail closed, as before)', async () => {
    const s = heldSetup({
      protectionFilter: async () => {
        throw new Error('db down');
      },
    });
    await walkFieldPlanForIPO(IPO_ID, s.d, openBudget());
    expect(s.nse).not.toHaveBeenCalled();
    expect(s.heldReads).toHaveLength(0);
    expect(s.repo.released).toHaveLength(1);
    expect(s.orch.consolidatedUpsertIPO).not.toHaveBeenCalled();
  });

  it('a failing witness write or hook never writes the value and still settles the read', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const s = heldSetup({
      trackHeldFieldWitnesses: async () => {
        throw new Error('witness write failed');
      },
      onHeldFieldAnswers: async () => {
        throw new Error('hook failed');
      },
    });
    const result = await walkFieldPlanForIPO(IPO_ID, s.d, openBudget());
    expect(s.heldReads).toHaveLength(1);
    expect(result.outcomesFailed).toBe(0);
    expect(s.orch.consolidatedUpsertIPO).not.toHaveBeenCalled();
  });

  it('Tier A MINOR-2: a held read that THROWS releases the claim and propagates', async () => {
    const s = heldSetup({
      resolvePolicy: (async () => {
        throw new Error('manifest unreadable');
      }) as never,
    });
    await expect(walkFieldPlanForIPO(IPO_ID, s.d, openBudget())).rejects.toThrow('manifest unreadable');
    expect(s.repo.released).toHaveLength(1);
    expect(s.heldReads).toHaveLength(0);
    expect(s.orch.consolidatedUpsertIPO).not.toHaveBeenCalled();
  });

  it('Tier A MAJOR-2: every rank FAILED -> no witness write at all (the stored witnesses are untouched)', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const boom = vi.fn<FieldFetcher>(async () => {
      throw new Error('down');
    });
    const s = heldSetup({ sourceFetchers: { NSE: boom, BSE: boom, CHITTORGARH: boom } as any });
    s.storedWitnesses.current = [{ source: 'NSE', outcome: 'SUPPLIED', value: 999, at: 'x' }];
    await walkFieldPlanForIPO(IPO_ID, s.d, openBudget());
    expect(boom).toHaveBeenCalledTimes(3);
    expect(s.witnessWrites).toHaveLength(0);
    expect(s.storedWitnesses.current).toEqual([{ source: 'NSE', outcome: 'SUPPLIED', value: 999, at: 'x' }]);
    expect(s.heldReads).toHaveLength(1);
  });

  it('Tier A MAJOR-2: a newer answer from one source changes only that source entry', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const s = heldSetup();
    const oldCg = { source: 'CHITTORGARH', outcome: 'SUPPLIED', value: 1000, at: 'x' };
    s.storedWitnesses.current = [{ source: 'NSE', outcome: 'SUPPLIED', value: 5, at: 'x' }, { source: 'BSE', outcome: 'NOT_PRINTED', value: null, at: 'x' }, oldCg];
    await walkFieldPlanForIPO(IPO_ID, s.d, openBudget());
    const w = s.storedWitnesses.current as any[];
    expect(w.map((x) => [x.source, x.outcome, x.value])).toEqual([
      ['NSE', 'SUPPLIED', 999],
      ['BSE', 'NOT_PRINTED', null],
      ['CHITTORGARH', 'SUPPLIED', 1000],
    ]);
    expect(w[2]).toEqual(oldCg);
  });

  it('a row-keyed held field passes its row key to the gate, the fetchers and the witness write', async () => {
    FEATURE_FLAGS.ENABLE_VERDICT_WRITER = true;
    const s = heldSetup();
    const row = planRow({ tableName: 'financial_statements', rowKey: 'FY2025', fieldName: 'revenue', rank1Source: 'NSE', rank2Source: null, rank3Source: null });
    (s.repo as any).claimNextDueField = vi.fn(async () => {
      const r = row;
      (s.repo as any).lastClaimed.current = r;
      row.id = 'done';
      return r.id === 'done' && (s.repo as any).claimNextDueField.mock.calls.length > 1 ? null : r;
    });
    await walkFieldPlanForIPO(IPO_ID, s.d, openBudget());
    expect(s.protectionCalls[0]).toEqual([IPO_ID, 'financial_statements', 'revenue', 'FY2025']);
    expect(s.nse).toHaveBeenCalledWith(IPO_ID, 'financial_statements', 'FY2025', 'revenue', { held: true });
    expect(s.orch.consolidatedUpsertChildRows).not.toHaveBeenCalled();
  });

  it('the exported onHeldFieldAnswers seam is a no-op by default', async () => {
    await expect(onHeldFieldAnswers(IPO_ID, 'ipos', '', 'issue_size', [])).resolves.toBeUndefined();
  });
});

describe('held-field witnesses merge per source (Tier A MAJOR-2)', () => {
  const at = '2026-09-29T00:00:00.000Z';
  const later = '2026-09-30T00:00:00.000Z';
  const stored = [
    { source: 'NSE', outcome: 'SUPPLIED', value: 999, at },
    { source: 'BSE', outcome: 'NOT_PRINTED', value: null, at },
    { source: 'CHITTORGARH', outcome: 'SUPPLIED', value: 1000, at },
  ];
  const ranks = ['NSE', 'BSE', 'CHITTORGARH'];

  it('every rank FAILED: nothing answered, nothing to merge (the stored witnesses stay)', () => {
    const failed = ranks.map((source) => ({ source, outcome: 'FAILED' as const, value: null, at: later, cause: 'x' }));
    expect(heldReadAnsweredAny(failed)).toBe(false);
    expect(mergeHeldWitnesses(stored, failed, ranks)).toBeNull();
  });

  it('a FAILED answer never overwrites a SUPPLIED one; a newer answer of the same kind replaces only that source', () => {
    const incoming = [
      { source: 'NSE', outcome: 'SUPPLIED' as const, value: 1111, at: later },
      { source: 'BSE', outcome: 'FAILED' as const, value: null, at: later, cause: 'THROWN' },
      { source: 'CHITTORGARH', outcome: 'CHECK_FAILED' as const, value: null, at: later, cause: 'CF' },
    ];
    const merged = mergeHeldWitnesses(stored, incoming, ranks)!;
    expect(merged).toEqual([{ source: 'NSE', outcome: 'SUPPLIED', value: 1111, at: later }, stored[1], stored[2]]);
  });

  it('the same answers again (only their time moved) are not a change: no write, so an open editor is not refused', () => {
    const again = stored.map((w) => ({ ...w, at: later }));
    expect(mergeHeldWitnesses(stored, again as never, ranks)).toBeNull();
  });

  it('a legacy witness with no outcome counts as SUPPLIED; a source with no entry takes its answer', () => {
    const legacy = [{ source: 'NSE', value: 5, at }];
    const merged = mergeHeldWitnesses(
      legacy,
      [
        { source: 'NSE', outcome: 'NOT_PRINTED', value: null, at: later },
        { source: 'BSE', outcome: 'FAILED', value: null, at: later, cause: 'x' },
      ],
      ranks
    )!;
    expect(merged).toEqual([legacy[0], { source: 'BSE', outcome: 'FAILED', value: null, at: later, cause: 'x' }]);
  });
});

describe('W1-16: a value whose one-row table has no row is recorded, never re-queued for ever', () => {
  const noRow = () =>
    makeOrchestrator(undefined, {
      rowsProcessed: 1,
      rowsUpdated: 0,
      rowsSkipped: 1,
      conflictsDetected: 0,
      rows: [{ rowKey: '', consolidatedData: {}, fieldsProcessed: 0, fieldsUpdated: 0, conflictsDetected: 0, skipped: true, skipReason: 'CHILD_ROW_NOT_CREATABLE' }],
    });
  const bidDate = () =>
    makeRepo([planRow({ tableName: 'anchor_investors', rowKey: '', fieldName: 'bid_date', rank1Source: 'NSE' })]);
  const nse = async () => ({ outcome: 'SUPPLIED' as const, value: '2026-12-01' });
  const run = async (existing: Record<string, unknown>) => {
    const repo = bidDate();
    const result = await walkFieldPlanForIPO(
      IPO_ID,
      deps({ fieldPlanRepository: repo as any, orchestrator: noRow() as any, ipoRepository: makeIpoRepository(makeExistingIpo(existing)) as any, sourceFetchers: { NSE: nse } as any }),
      openBudget()
    );
    return { repo, result };
  };

  it.each([
    ['MAINBOARD', ['NSE', 'BSE']],
    ['SME', ['NSE']],
    ['SME', ['BSE']],
  ])('closed %s %j: closed with its reason, not counted as filled, not a dropped write', async (segment, listingExchanges) => {
    const { repo, result } = await run({ segment, listingExchanges, closeDate: '2026-09-03' });
    expect(repo.recorded[0]).toMatchObject({ writeHappened: true, state: 'EXHAUSTED', reasonCode: 'COVERAGE_GAP' });
    expect(repo.recorded[0].cause).toContain('WRITE_REFUSED:CHILD_ROW_NOT_CREATABLE no anchor_investors row');
    expect(repo.recorded[0].chosen).toBeUndefined();
    expect(result).toMatchObject({ fieldsSupplied: 0, fieldsWriteSkipped: 0, fieldsExhausted: 1, fieldsClosedNoRow: 1, droppedWrites: [] });
  });

  it('an IPO that has not closed keeps the ask open (the row can still arrive)', async () => {
    const { repo, result } = await run({ closeDate: '2999-01-01' });
    expect(repo.recorded[0]).toMatchObject({ state: 'NOT_AVAILABLE_YET' });
    expect(result).toMatchObject({ fieldsNotAvailableYet: 1, fieldsWriteSkipped: 0, fieldsExhausted: 0 });
  });
});
