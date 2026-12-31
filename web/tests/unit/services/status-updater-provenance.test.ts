/**
 * E-status-updater-prov (OD-88, OD-73): a status flip made by the updater refreshes the (ipos, '', status)
 * field_sources row in the same transaction, on the database clock, never over an ADMIN row, and a failed flip
 * does not stop the others.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Row = {
  id: string; slug: string; companyName: string; status: string;
  openDate: string | null; closeDate: string | null; listingDate: string | null; scraperLocked: boolean;
};

let queryRows: Row[] = [];
const ops: { kind: string; id?: string; sql?: string; values?: unknown[]; set?: Record<string, unknown> }[] = [];
let provenanceRowsByIpo: Record<string, number> = {};
let failFlipFor: string | null = null;
let heldRows: { ipoId: string }[] = [];

vi.mock('drizzle-orm', () => ({
  eq: (_col: unknown, value: unknown) => ({ __eq: value }),
  sql: Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => ({ __sql: strings.join('?'), values }), {
    join: (parts: unknown[]) => parts,
    raw: (text: string) => text,
  }),
}));

vi.mock('@/lib/db', () => {
  const ipos = new Proxy({}, { get: (_t, prop) => ({ __col: String(prop) }) });
  const db = {
    select: () => ({ from: () => Promise.resolve(queryRows) }),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const before = ops.length;
      try {
        return await fn(db);
      } catch (e) {
        ops.length = before; // rollback: nothing of this flip survives
        throw e;
      }
    },
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: (cond: { __eq: string }) => {
          if (failFlipFor === cond.__eq) return Promise.reject(new Error('connection lost'));
          ops.push({ kind: 'ipos', id: cond.__eq, set: values });
          return Promise.resolve();
        },
      }),
    }),
    execute: async (q: { __sql: string; values: unknown[] }) => {
      // the admin-hold reads are not writes
      if (/field_protection_metadata|FOR NO KEY UPDATE/.test(q.__sql)) {
        return { rows: q.__sql.includes('FOR NO KEY UPDATE') ? [] : heldRows };
      }
      const id = q.values.find((v) => typeof v === 'string' && String(v).startsWith('ipo-')) as string;
      ops.push({ kind: 'field_sources', id, sql: q.__sql, values: q.values });
      const n = provenanceRowsByIpo[id] ?? 0;
      return { rows: Array.from({ length: n }, (_, i) => ({ id: `fs-${i}` })) };
    },
  };
  return { getDb: async () => db, ipos };
});

vi.mock('@/lib/cache/redis-client', () => ({
  getRedisClient: () => ({ del: vi.fn().mockResolvedValue(1), keys: vi.fn().mockResolvedValue([]) }),
}));
vi.mock('@ipodhan/shared/repositories/data-conflicts-repository', () => ({
  DataConflictsRepository: class { async findUnresolvedForIPO() { return []; } },
}));

import { updateIPOStatuses, statusFlipLineage } from '@/lib/services/status-updater-service';
import { decideBackwardMove, type StatusEvidence } from '@ipodhan/shared/utils/ipo-status-ladder';

const row = (over: Partial<Row>): Row => ({
  id: 'ipo-1', slug: 's-1', companyName: 'Co One Ltd', status: 'OPEN',
  openDate: '2026-12-11', closeDate: '2026-12-15', listingDate: null, scraperLocked: false, ...over,
});
const NOW = new Date('2026-12-16T05:00:00+05:30');
const noEvidence = async () => [];
const run = () => updateIPOStatuses({ now: NOW, loadEvidence: noEvidence, loadListingEvidence: async () => false });

beforeEach(() => { queryRows = []; ops.length = 0; provenanceRowsByIpo = {}; failFlipFor = null; heldRows = []; });

describe('a status flip refreshes its provenance row in the same transaction', () => {
  it('writes ipos and the status field_sources row, counts it refreshed', async () => {
    queryRows = [row({})];
    provenanceRowsByIpo = { 'ipo-1': 1 };
    const result = await run();
    expect(ops.map((o) => o.kind)).toEqual(['ipos', 'field_sources']);
    expect(result.statusProvenanceRefreshed).toBe(1);
    expect(result.statusProvenanceMissing).toBe(0);
    expect(result.total).toBe(1);
  });

  it('uses the database clock, keeps source untouched and guards ADMIN inside the UPDATE', async () => {
    queryRows = [row({})];
    provenanceRowsByIpo = { 'ipo-1': 1 };
    await run();
    const q = ops.find((o) => o.kind === 'field_sources')!;
    expect(q.sql).toContain('updated_at = now()');
    expect(q.sql).toContain("source <> 'ADMIN'");
    expect(q.sql).toContain('previous_source = source');
    expect(q.sql).not.toMatch(/\bSET\s+source\b|,\s*source\s*=/);
    expect(q.values).toContain('OPEN');
    expect(q.values).toContain(JSON.stringify(statusFlipLineage('OPEN', 'CLOSED')));
  });

  it('an old row with no status row (or an ADMIN row) is flipped as before and counted missing, nothing created', async () => {
    queryRows = [row({})];
    provenanceRowsByIpo = { 'ipo-1': 0 };
    const result = await run();
    expect(result.total).toBe(1);
    expect(result.statusProvenanceMissing).toBe(1);
    expect(result.statusProvenanceRefreshed).toBe(0);
    expect(ops.filter((o) => o.kind === 'field_sources').every((o) => !/INSERT/i.test(o.sql ?? ''))).toBe(true);
  });

  it('a failed flip rolls back, is counted, and the next flip still runs', async () => {
    queryRows = [row({ id: 'ipo-1', slug: 's-1' }), row({ id: 'ipo-2', slug: 's-2', companyName: 'Co Two Ltd' })];
    provenanceRowsByIpo = { 'ipo-1': 1, 'ipo-2': 1 };
    failFlipFor = 'ipo-1';
    const result = await run();
    expect(result.failedFlips).toBe(1);
    expect(result.total).toBe(1);
    expect(result.updatedIPOs.map((u) => u.id)).toEqual(['ipo-2']);
    expect(ops.filter((o) => o.id === 'ipo-1')).toEqual([]);
    expect(ops.filter((o) => o.id === 'ipo-2').map((o) => o.kind)).toEqual(['ipos', 'field_sources']);
  });
});

describe('the refreshed status row time changes what the ladder accepts', () => {
  const at = (iso: string) => new Date(iso);
  const dates = { openDate: '2026-12-11', closeDate: '2026-12-18', listingDate: null };
  const evidence = (statusAt: string): StatusEvidence[] => [
    { fieldName: 'closeDate', source: 'NSE', previousValue: '2026-12-15', previousSource: 'NSE', updatedAt: at('2026-12-15T10:00:00Z') },
    { fieldName: 'status', source: 'NSE', previousValue: 'OPEN', previousSource: 'NSE', updatedAt: at(statusAt) },
  ];
  it('a close-date extension that predates the flip no longer authorises a backward move', () => {
    const d = decideBackwardMove('CLOSED', 'OPEN', dates, evidence('2026-12-15T12:00:00Z')); // status row refreshed after the extension
    expect(d.allowed).toBe(false);
  });
  it('the same extension still authorises it when the status row is older (the stale-row behaviour this fixes)', () => {
    const d = decideBackwardMove('CLOSED', 'OPEN', dates, evidence('2026-12-14T12:00:00Z'));
    expect(d.allowed).toBe(true);
  });
  it('an extension that arrives after the flip is still allowed', () => {
    const ev = evidence('2026-12-15T09:00:00Z'); // flip refreshed 09:00, extension written 10:00
    expect(decideBackwardMove('CLOSED', 'OPEN', dates, ev).allowed).toBe(true);
  });
});

describe('an admin-held status is kept and reported when the dates no longer support it', () => {
  it('writes nothing for a held status past its close date', async () => {
    queryRows = [row({})];
    heldRows = [{ ipoId: 'ipo-1' }];
    const result = await run();
    expect(ops).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.heldContradictions).toEqual([{ id: 'ipo-1', slug: 's-1', companyName: 'Co One Ltd', held: 'OPEN', byDates: 'CLOSED', wholeIpo: false }]);
  });

  it('reports a locked IPO the same way, and stays quiet when the held status agrees with the dates', async () => {
    queryRows = [row({ scraperLocked: true }), row({ id: 'ipo-2', slug: 's-2', status: 'CLOSED' })];
    heldRows = [{ ipoId: 'ipo-2' }];
    const result = await run();
    expect(ops).toEqual([]);
    expect(result.heldContradictions.map((h) => h.id)).toEqual(['ipo-1']);
  });
});
