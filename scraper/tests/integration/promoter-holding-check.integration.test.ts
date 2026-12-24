// implements: E-sme-sub-zero (OD-308) — the promoter holding check's candidates and verdicts on real Postgres.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
// Relative imports, not the `@ipodhan/shared` alias (see rhp-promoters-peers-persist.integration.test.ts).
import * as schema from '../../../packages/shared/src/db/schema';
import { makePromoterHoldingCheckDeps, pendingHoldingColumns } from '../../src/services/promoter-holding-check.js';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const pool = createUtcPool({ ...resolveTestPoolTarget(), max: 3 });
const IPO_ID = '00000000-0000-4000-8000-000000002990';
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [] } as never;
const silent = { info: () => {}, warn: () => {} };

describe.skipIf(!process.env.DATABASE_URL)('promoter holding check on real Postgres', () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const clear = () => db.delete(schema.ipos).where(eq(schema.ipos.id, IPO_ID));
  const deps = () => makePromoterHoldingCheckDeps({ db: db as never, redis: noRedis, fetchHtml: async () => '', logger: silent });
  const candidate = async () => (await deps().loadCandidates()).find((c) => c.ipoId === IPO_ID)!;
  const sources = () => db.select().from(schema.fieldSources).where(eq(schema.fieldSources.ipoId, IPO_ID));

  beforeAll(async () => {
    const { rows } = await pool.query('select current_database()');
    if (rows[0].current_database !== 'ipodhan_test') throw new Error(`Refusing: connected to ${rows[0].current_database}`);
    db = drizzle(pool, { schema });
  });
  afterAll(async () => {
    await clear();
    await pool.end();
  });
  beforeEach(async () => {
    await clear();
    await db.insert(schema.ipos).values({
      id: IPO_ID, companyName: 'Holding Check Limited', slug: 'od299-holding-test', segment: 'MAINBOARD',
      offeringType: 'IPO', status: 'LISTED', openDate: '2026-12-01',
    } as never);
    await db.insert(schema.financialData).values({
      ipoId: IPO_ID, promoterHoldingPreIssue: '28.79', promoterHoldingPostIssue: '16.94',
    } as never);
    await db.insert(schema.fieldSources).values({
      ipoId: IPO_ID, tableName: 'financial_data', rowKey: '', fieldName: 'promoterHoldingPreIssue',
      source: 'DRHP', confidence: 90, dataLineage: { documentId: 'd1' },
    } as never);
  });

  it('records a verdict beside the value without changing who wrote it, for rows with and without provenance', async () => {
    const before = await candidate();
    expect(pendingHoldingColumns(before)).toEqual(['promoterHoldingPreIssue', 'promoterHoldingPostIssue']);
    const mark = (value: string) => ({ verdict: 'DIFFERS' as const, value, tries: 1, compared: 83.5, url: null, at: 't' });
    await deps().write(before, [
      { column: 'promoterHoldingPreIssue', mark: mark('28.79') },
      { column: 'promoterHoldingPostIssue', mark: mark('16.94') },
    ]);
    const pre = (await sources()).find((r) => r.fieldName === 'promoterHoldingPreIssue')!;
    expect(pre.confidence).toBe(90);
    expect(pre.dataLineage).toMatchObject({ documentId: 'd1', holdingCheck: { verdict: 'DIFFERS' } });
    expect((await sources())).toHaveLength(2);
    // The value nobody can trace is not labelled as the draft's: the lowest source, at no confidence.
    const post = (await sources()).find((r) => r.fieldName === 'promoterHoldingPostIssue')!;
    expect([post.source, post.confidence]).toEqual(['API_FALLBACK', 0]);
    expect(pendingHoldingColumns(await candidate())).toEqual([]);
  });
});
