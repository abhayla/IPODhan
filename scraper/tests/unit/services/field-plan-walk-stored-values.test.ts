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

  it.each([
    ['its rank timed out', (async () => ({ outcome: 'CHECK_FAILED', reason: 'timeout', transient: true })) as FieldFetcher, 'DOC'],
    ['the stored source is not ranked', notPrinted, 'CHITTORGARH'],
  ])('leaves the row open when %s', async (_n, fetcher, source) => {
    const h = harness('financial_data', 'market_cap', fetcher, { storedValueReader: async () => ({ present: true, source }) });
    await h.run();
    expect(h.recorded[0].state).not.toBe('SUPPLIED');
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
  const doc = (over: Record<string, unknown> = {}) => ({
    id: 'd-rhp', type: 'RHP', sha256: null, extractionStatus: 'COMPLETED', isActive: true, filingDate: '2026-09-20', ...over,
  });
  const reader = (values: unknown[], records: Array<{ source: string; documentId: string | null }>, documents = [doc()]) =>
    makeStoredValueReader({
      columnValues: async () => values,
      provenance: async () => records,
      documents: async () => documents,
      manifestDocumentType: () => 'RHP',
    });
  const read = (r: ReturnType<typeof reader>, table: string, field = 'marketCap') => r(IPO_ID, table, field, 'x');

  it('credits a filing value with the document it names', async () => {
    const r = reader(['12.00'], [{ source: 'DRHP', documentId: 'd-rhp' }]);
    expect(await read(r, 'financial_data')).toMatchObject({ present: true, source: 'DOC', documentId: 'd-rhp', documentType: 'RHP' });
  });

  it.each([
    ['a draft', doc({ type: 'DRHP' })],
    ['a superseded document', doc({ isActive: false })],
    ['a document not finished reading', doc({ extractionStatus: 'FAILED' })],
  ])('does not credit a value from %s', async (_n, document) => {
    const r = reader(['12.00'], [{ source: 'DRHP', documentId: 'd-rhp' }], [document]);
    expect((await read(r, 'financial_data')).present).toBe(false);
  });

  it('does not credit a filing value that names no document', async () => {
    const r = reader(['12.00'], [{ source: 'DRHP', documentId: null }]);
    expect((await read(r, 'financial_data')).present).toBe(false);
  });

  it('keeps a website source as recorded', async () => {
    const r = reader(['12.00'], [{ source: 'CHITTORGARH', documentId: null }]);
    expect(await read(r, 'financial_data')).toEqual({ present: true, source: 'CHITTORGARH' });
  });

  it('assumes no document writer where nothing was recorded', async () => {
    for (const table of ['financial_data', 'ipo_valuation', 'brlm_track_record', 'anchor_investors']) {
      expect((await read(reader(['12.00'], []), table)).present).toBe(false);
    }
    expect(await read(reader(['KFin'], []), 'registrars', 'name')).toEqual({ present: true, source: 'REG' });
  });

  it('proves a filing date by its own document row', async () => {
    expect(await read(reader(['2026-09-20'], []), 'documents', 'filingDate')).toMatchObject({ source: 'DOC', documentId: 'd-rhp' });
    expect((await read(reader(['2026-09-20'], [], [doc({ type: 'DRHP' })]), 'documents', 'filingDate')).present).toBe(false);
  });

  it('counts no empty text or empty list, and no table it does not own', async () => {
    expect((await read(reader([null, '', []], []), 'registrars')).present).toBe(false);
    expect((await read(reader(['x'], []), 'ipos')).present).toBe(false);
  });
});
