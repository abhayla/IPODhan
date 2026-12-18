import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { sql } from 'drizzle-orm';

vi.mock('@ipodhan/shared/services/field-hold', () => ({
  protectionTableName: (t: string) => t,
  lockAndReadFieldHolds: async (_tx: unknown, ids: string[]) => new Map(ids.map((id) => [id, { hidden: false, writeBlocked: false, protectedFields: new Set<string>() }])),
}));

import { repairLoneLeg, type LoneLegCandidate } from '../../../src/services/lone-leg-repair.js';
import { getShadowCounters, resetShadowCounters } from '@ipodhan/shared/write-path';

const dialect = new PgDialect();
const IPO = '3f1c2b4e-5a6d-4e7f-8a9b-0c1d2e3f4a5b';

function fakeDb() {
  const statements: string[] = [];
  const db = {
    async execute(q: ReturnType<typeof sql>) {
      const text = dialect.sqlToQuery(q).sql;
      statements.push(text);
      if (/FROM ipos i JOIN ipo_details d/.test(text)) return { rows: [{ issue_size: '1000', fresh_issue: null, ofs_issue: '1500', fresh_prov: null, ofs_prov: null }] };
      if (/SELECT source FROM field_sources/.test(text)) return { rows: [{ source: 'DRHP' }] };
      return { rows: [{ ipo_id: IPO, id: 'p1' }] };
    },
    async transaction<T>(fn: (tx: typeof db) => Promise<T>) {
      return fn(db);
    },
  };
  return { db, statements };
}

const row = { ipoId: IPO, slug: 'acme', issueSize: 1000, freshIssue: null, ofsIssue: 1500, legClass: 'above_total' } as unknown as LoneLegCandidate;

describe('lone-leg repair clears through the shared ipo_details door (W8c)', () => {
  beforeEach(() => resetShadowCounters());

  it('apply: the leg is cleared by the door and the write gate counts it', async () => {
    const { db, statements } = fakeDb();
    const r = await repairLoneLeg(db as never, row, { apply: true });
    expect(r.cleared).toEqual(['ipo_details.ofsIssue']);
    expect(statements.some((s) => /UPDATE "ipo_details" SET "ofs_issue" = NULL/.test(s))).toBe(true);
    expect(getShadowCounters()['lone-leg-repair.clear|repair-lone-leg']?.writes).toBe(1);
  });

  it('dry run: nothing is written and the gate counts nothing', async () => {
    const { db, statements } = fakeDb();
    const r = await repairLoneLeg(db as never, row, { apply: false });
    expect(r.cleared).toEqual(['ipo_details.ofsIssue']);
    expect(statements.some((s) => /UPDATE "ipo_details"/.test(s))).toBe(false);
    expect(getShadowCounters()['lone-leg-repair.clear|repair-lone-leg']).toBeUndefined();
  });
});
