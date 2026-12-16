import { describe, it, expect } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { readFileSync } from 'node:fs';
import { snapshottingWriter, leadManagerLedgerEntries, fetchBseLeadManagers, classifyPartialLeadManagers, leadManagerKey } from '../../../scripts/repair-lead-managers-from-payload.js';

const dialect = new PgDialect();

/**
 * #457 round 3 (review MINOR 1): the lead-managers before-snapshot is taken on the WRITE's own
 * transaction handle, locked FOR UPDATE, before the write runs; the after-snapshot on the same
 * handle after it. A before read on a separate pool connection could see a value the write
 * never replaced.
 */
describe('snapshottingWriter', () => {
  it('reads before (FOR UPDATE) -> runs the write -> reads after, all on the transaction handle', async () => {
    const events: string[] = [];
    const tx = {
      execute: async (q: unknown) => {
        const text = dialect.sqlToQuery(q as never).sql;
        events.push(`${/for update/i.test(text) ? 'locked' : 'plain'}:${/from ipos/i.test(text) ? 'ipos' : 'field_sources'}`);
        return { rows: [/from ipos/i.test(text) ? { lead_managers: null, updated_at: 't0' } : { id: 'fs1', source: 'BSE' }] };
      },
    };
    const base = {
      transaction: async <T>(fn: (t: unknown) => Promise<T>) => fn(tx),
      update: () => undefined,
      select: () => undefined,
      insert: () => undefined,
      execute: async () => ({ rows: [] }),
    };
    const sink: { before?: any; after?: any } = {};
    const out = await snapshottingWriter(base as never, 'ipo-1', sink).transaction(async (t) => {
      expect(t).toBe(tx);
      events.push('write');
      return 'ok';
    });
    expect(out).toBe('ok');
    expect(events).toEqual(['locked:ipos', 'locked:field_sources', 'write', 'plain:ipos', 'plain:field_sources']);
    expect(sink.before.ipo).toEqual({ lead_managers: null, updated_at: 't0' });
    expect(sink.after.fs).toEqual({ id: 'fs1', source: 'BSE' });
  });

  it('ledger entries carry the locked before-values', () => {
    const changes = leadManagerLedgerEntries(
      'ipo-1',
      { ipo: { lead_managers: null, updated_at: 't0' }, fs: null },
      { ipo: { lead_managers: ['A Ltd'], updated_at: 't1' }, fs: { id: 'fs1', source: 'BSE' } }
    );
    expect(changes).toEqual([
      { table: 'ipos', rowKey: 'ipo-1', field: 'lead_managers', before: null, after: ['A Ltd'] },
      { table: 'ipos', rowKey: 'ipo-1', field: 'updated_at', before: 't0', after: 't1' },
      { table: 'field_sources', rowKey: 'fs1', field: '(row)', before: null, after: { id: 'fs1', source: 'BSE' } },
    ]);
  });
});

describe('fetchBseLeadManagers (D review E-fl-lm-brlmcount B3)', () => {
  const quiet = () => undefined;
  const asFetch = (f: unknown) => f as typeof fetch;

  it('a network error is logged and returns null instead of stopping the run', async () => {
    const log = console.log;
    console.log = quiet;
    try {
      const r = await fetchBseLeadManagers(1, asFetch(async () => { throw new Error('ECONNRESET'); }));
      expect(r).toBeNull();
    } finally { console.log = log; }
  });
  it('a reply that is not JSON returns null', async () => {
    const log = console.log;
    console.log = quiet;
    try {
      const r = await fetchBseLeadManagers(1, asFetch(async () => ({ ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } })));
      expect(r).toBeNull();
    } finally { console.log = log; }
  });
  it('a non-OK reply and a body with no IPONO_0 row both return null', async () => {
    const log = console.log;
    console.log = quiet;
    try {
      expect(await fetchBseLeadManagers(1, asFetch(async () => ({ ok: false, status: 403 })))).toBeNull();
      expect(await fetchBseLeadManagers(1, asFetch(async () => ({ ok: true, json: async () => ({}) })))).toBeNull();
    } finally { console.log = log; }
  });
  it('a payload row returns the parsed, de-duplicated names', async () => {
    const row = { Book_Running_Lead_Manager: 'A Capital Limited^|||', Co_Book_Running_Lead_Manager: 'NA^||||#B Securities Limited^|||#A Capital Limited^|||' };
    const r = await fetchBseLeadManagers(1, asFetch(async () => ({ ok: true, json: async () => ({ IPONO_0: [row] }) })));
    expect(r).toEqual(['A Capital Limited', 'B Securities Limited']);
  });
});

describe('tool setup on the server (D review E-fl-lm-brlmcount B1, B2)', () => {
  const src = readFileSync(new URL('../../../scripts/repair-lead-managers-from-payload.ts', import.meta.url), 'utf8');
  it('does not build its own pg Pool from discrete DATABASE_* params (the Linux env files carry DATABASE_URL only)', () => {
    expect(src).not.toMatch(/resolveDiscreteDbParams/);
    expect(src).not.toMatch(/new Pool\(/);
  });
  it('a failed write is caught per row so the ledger of the rows already written is still written', () => {
    expect(src).toMatch(/WRITE FAILED for/);
  });
  it('--apply needs --expect-db and passes it to openRepairDb', () => {
    expect(src).toMatch(/readExpectDbFlag\(process\.argv\)/);
    expect(src).toMatch(/--apply needs --expect-db/);
    expect(src).toMatch(/expectDb,\n/);
  });
});

describe('classifyPartialLeadManagers (row E-fl-lm-partial)', () => {
  it('a payload name that is only contact detail is SANITIZER_DROPS: the write choke can never store it', () => {
    const r = classifyPartialLeadManagers(['A Capital Limited', 'Tel: +91 22 6807 7100'], ['A Capital Limited']);
    expect(r.verdict).toBe('SANITIZER_DROPS');
    expect(r.sanitizerDropped).toEqual(['Tel: +91 22 6807 7100']);
  });
  it('a keyword-less firm (BNP Paribas) is storable, so a shorter stored list is NOT_STORED, not SANITIZER_DROPS', () => {
    const r = classifyPartialLeadManagers(['A Capital Limited', 'BNP Paribas'], ['A Capital Limited']);
    expect(r.verdict).toBe('NOT_STORED');
    expect(r.sanitizerDropped).toEqual([]);
  });
  it('a storable payload name missing from a shorter stored list is NOT_STORED', () => {
    const r = classifyPartialLeadManagers(['A Capital Limited', 'B Securities Limited'], ['A Capital Limited']);
    expect(r.verdict).toBe('NOT_STORED');
    expect(r.notStored).toEqual(['B Securities Limited']);
  });
  it('spelling is formatting, not a missing manager (OD-57c): Private Limited vs Pvt Ltd, Company vs Co., & vs and', () => {
    expect(classifyPartialLeadManagers(['Kotak Mahindra Capital Company Limited', 'Axis Capital Limited'], ['Kotak Mahindra Capital Co. Ltd', 'Axis Capital Ltd']).verdict).toBe('STALE_COUNT');
    expect(classifyPartialLeadManagers(['Citigroup Global Markets India Private Limited', 'X Securities Limited'], ['Citigroup Global Markets India Pvt Ltd']).notStored).toEqual(['X Securities Limited']);
    expect(leadManagerKey('Bajaj & Co Limited')).toBe(leadManagerKey('Bajaj and Company Ltd'));
  });
  it('the same name twice in the payload is DUPLICATE_IN_PAYLOAD, not a missing manager', () => {
    expect(classifyPartialLeadManagers(['ICICI Securities Limited', 'ICICI Securities Limited'], ['ICICI Securities Limited']).verdict).toBe('DUPLICATE_IN_PAYLOAD');
  });
  it('a name with a contact tail is read as its company cell, not counted as dropped', () => {
    expect(classifyPartialLeadManagers(['A Capital Limited\tTel: 022 1234'], ['A Capital Limited']).sanitizerDropped).toEqual([]);
  });
  it('a payload that lists exactly what is stored under another count is STALE_COUNT', () => {
    expect(classifyPartialLeadManagers(['A Capital Limited'], ['a capital  limited']).verdict).toBe('STALE_COUNT');
  });
});

describe('--report-partial safety (D review E-fl-lm-partial B2, W3, W4)', () => {
  const wf = readFileSync(new URL('../../../../.github/workflows/repair-lead-managers-from-payload.yml', import.meta.url), 'utf8');
  const tool = readFileSync(new URL('../../../scripts/repair-lead-managers-from-payload.ts', import.meta.url), 'utf8');
  it('the workflow refuses report_partial together with apply, with a printed reason', () => {
    expect(wf).toMatch(/report_partial is a read-only reading; run it with apply=false/);
  });
  it('the workflow refuses a served release whose tool lacks --report-partial', () => {
    expect(wf).toMatch(/grep -q "report-partial"/);
  });
  it('the tool refuses --apply with --report-partial and guards the jsonb type', () => {
    expect(tool).toMatch(/--report-partial is read-only and cannot be combined with --apply/);
    expect(tool).toMatch(/jsonb_typeof\(i\.lead_managers\) = 'array'/);
  });
});
