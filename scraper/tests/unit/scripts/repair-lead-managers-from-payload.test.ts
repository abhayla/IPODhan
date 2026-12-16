import { describe, it, expect } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { readFileSync } from 'node:fs';
import { snapshottingWriter, leadManagerLedgerEntries, fetchBseLeadManagers } from '../../../scripts/repair-lead-managers-from-payload.js';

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
