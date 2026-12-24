// Row E-plan-walk-credit: a value another writer already saved closes its plan row. The walk asks
// every ranked source first; only when none supplies does it count the stored value, and writes nothing.
import { describe, it, expect, vi } from 'vitest';
import { walkFieldPlanForIPO, type FieldFetcher, type FieldPlanWalkDeps } from '../../../src/services/field-plan-walk.js';
import { makeStoredValueReader } from '../../../src/services/field-plan-walk-stored-values.js';

const IPO_ID = '00000000-0000-4000-8000-0000000660c1';

function harness(table: string, field: string, fetcher: FieldFetcher, over: Partial<FieldPlanWalkDeps>) {
  const recorded: any[] = [];
  const queue: any[] = [
    { id: 'p1', ipoId: IPO_ID, tableName: table, rowKey: '', fieldName: field, rank1Source: 'DOC', rank2Source: null, rank3Source: null, state: 'PENDING', attempts: 0, claimToken: 't' },
  ];
  const orchestrator = { consolidatedUpsertIPO: vi.fn(), consolidatedUpsertChildRows: vi.fn() };
  const deps = {
    fieldPlanRepository: {
      claimNextDueField: vi.fn(async () => queue.shift() ?? null),
      recordOutcome: vi.fn(async (p: any) => {
        recorded.push(p);
        return { written: true };
      }),
      releaseClaimUnrecorded: vi.fn(),
    },
    orchestrator,
    sourceFetchers: { DOC: fetcher },
    ipoRepository: { findById: vi.fn(async () => ({ id: IPO_ID, segment: 'MAINBOARD', companyName: 'T', offeringType: 'IPO' })) },
    resolvePolicy: () => ({ ranks: ['DOC'], documentType: undefined, origin: { kind: 'registry', version: 2 }, na: false }),
    ...over,
  } as unknown as FieldPlanWalkDeps;
  const run = () => walkFieldPlanForIPO(IPO_ID, deps, { deadlineMs: 1_000_000, now: () => 0 });
  return { run, recorded, orchestrator };
}

const unreadable: FieldFetcher = async () => ({ outcome: 'CHECK_FAILED', reason: 'DOC column read not implemented', transient: true, gap: 'COLUMN_READ_NOT_IMPLEMENTED' });
const notPrinted: FieldFetcher = async () => ({ outcome: 'NOT_PRINTED' });

describe('walk: credit a value another writer saved', () => {
  it.each([
    ['unreadable table', unreadable],
    ['every source says not printed', notPrinted],
  ])('%s: the row closes as SUPPLIED and nothing is written', async (_n, fetcher) => {
    const h = harness('financial_data', 'market_cap', fetcher, {
      storedValueReader: async () => ({ present: true, source: 'DOC' }),
    });
    const result = await h.run();
    expect(h.recorded[0]).toMatchObject({ state: 'SUPPLIED', chosen: { source: 'DOC', rank: 1 } });
    expect(result.fieldsSupplied).toBe(1);
    expect(h.orchestrator.consolidatedUpsertIPO).not.toHaveBeenCalled();
    expect(h.orchestrator.consolidatedUpsertChildRows).not.toHaveBeenCalled();
  });

  it('leaves the row open when nothing is stored', async () => {
    const h = harness('financial_data', 'market_cap', unreadable, {
      storedValueReader: async () => ({ present: false, source: null }),
    });
    await h.run();
    expect(h.recorded[0].state).toBe('CHECK_FAILED');
  });

  it('leaves the row open, with its cause, when the stored value cannot be read', async () => {
    const h = harness('financial_data', 'market_cap', unreadable, {
      storedValueReader: async () => {
        throw new Error('db down');
      },
    });
    await h.run();
    expect(h.recorded[0].state).toBe('CHECK_FAILED');
  });
});

describe('stored value reader', () => {
  const reader = (values: unknown[], provenance: string | null) =>
    makeStoredValueReader({
      columnValues: async () => values,
      provenanceSource: async () => provenance,
    });

  it('reads the source from provenance, DRHP meaning a filing', async () => {
    expect(await reader(['12.00'], 'DRHP')(IPO_ID, 'financial_data', 'marketCap')).toEqual({ present: true, source: 'DOC' });
    expect(await reader(['12.00'], 'CHITTORGARH')(IPO_ID, 'financial_data', 'marketCap')).toEqual({ present: true, source: 'CHITTORGARH' });
  });

  it('does not count a financial figure that no writer recorded', async () => {
    expect(await reader(['12.00'], null)(IPO_ID, 'financial_data', 'marketCap')).toEqual({ present: false, source: null });
  });

  it('names the only writer for tables that record no provenance', async () => {
    expect(await reader(['2026-09-20'], null)(IPO_ID, 'documents', 'filingDate')).toEqual({ present: true, source: 'DOC' });
    expect(await reader(['KFin'], null)(IPO_ID, 'registrars', 'name')).toEqual({ present: true, source: 'REG' });
  });

  it('counts no empty text or empty list, and no table it does not own', async () => {
    expect((await reader([null, '', []], 'DRHP')(IPO_ID, 'anchor_investors', 'investorList')).present).toBe(false);
    expect((await reader(['x'], 'DRHP')(IPO_ID, 'ipos', 'issueSize')).present).toBe(false);
  });
});
