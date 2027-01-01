// implements: E-sme-sub-zero (OD-308) — the promoter holding check's candidates and verdicts on real Postgres.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
// Relative imports, not the `@ipodhan/shared` alias (see rhp-promoters-peers-persist.integration.test.ts).
import * as schema from '../../../packages/shared/src/db/schema';
import { holdingCheckStepResult, loadHoldingCandidates, makePromoterHoldingCheckDeps, refusedHoldingDigestLines, pendingHoldingColumns, runPromoterHoldingCheck } from '../../src/services/promoter-holding-check.js';
import { runAdminDigest } from '../../src/services/admin-alerts.js';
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

  it.each([['MAINBOARD', 'NSE'], ['SME', 'NSE'], ['SME', 'BSE']])(
    '2A.5: a page refused three times leaves the holding unmarked and records the refusals (%s, %s)',
    async (segment, exchange) => {
      await db.update(schema.ipos).set({ segment, exchange, status: 'OPEN', verifierUrl: 'https://www.chittorgarh.com/ipo/holding-check/1/' } as never).where(eq(schema.ipos.id, IPO_ID));
      const page = `<script>"company_name":"Holding Check Limited","address_1":"1 Road"</script>`;
      const table = `<table><tr><td>Category</td><td>Pre IPO</td><td>Post IPO</td></tr><tr><td>Promoter &amp; Promoter Group</td><td>50%</td><td>40%</td></tr></table>`;
      const KNOWN = 'https://www.chittorgarh.com/ipo/known/9/';
      // A compared page that still reads, so a page truly not found would be counted in each cycle.
      const known = {
        ipoId: 'known', slug: 'known', companyName: 'Holding Check Limited', verifierUrl: null, openDate: '2026-12-01',
        columns: {
          promoterHoldingPreIssue: { value: '50', source: 'DRHP', lineage: { holdingCheck: { verdict: 'AGREES', value: '50', tries: 1, compared: 50 } } },
          promoterHoldingPostIssue: { value: null, source: null, lineage: null },
        },
      };
      for (let cycle = 0; cycle < 3; cycle++) {
        const real = deps();
        const summary = await runPromoterHoldingCheck({
          ...real,
          // The 6 hour memo would skip the later cycles.
          triedRecently: async () => false,
          loadCandidates: async () => [await candidate(), known],
          listedUrl: async (c) => (c.slug === 'known' ? KNOWN : null),
          fetchHtml: async () => page + table,
          pageIsOwn: async (_id, url) => url === KNOWN,
        });
        // The first run fails; the stored mark keeps the repeats from failing the job again.
        expect(holdingCheckStepResult(summary)).toMatchObject(
          cycle === 0 ? { success: false, errors: [expect.stringContaining('refused, not compared (1): ')] } : { success: true }
        );
      }
      const after = await candidate();
      expect(pendingHoldingColumns(after)).toEqual(['promoterHoldingPreIssue', 'promoterHoldingPostIssue']);
      for (const row of await sources()) {
        expect(row.dataLineage).not.toHaveProperty('holdingCheck');
        expect(row.dataLineage).toMatchObject({ holdingRefusal: { times: 3, alarmed: true } });
      }
      expect((await sources()).find((r) => r.fieldName === 'promoterHoldingPreIssue')).toMatchObject({ source: 'DRHP', confidence: 90 });
    }
  );

  it.each([['MAINBOARD', 'NSE'], ['SME', 'NSE'], ['SME', 'BSE']])(
    '2A.5: the next digest names a refused IPO whatever happened to its alert, until it is compared (%s, %s)',
    async (segment, exchange) => {
      await db.update(schema.ipos).set({ segment, exchange, status: 'OPEN' } as never).where(eq(schema.ipos.id, IPO_ID));
      const page = `<script>"company_name":"Holding Check Limited","address_1":"1 Road"</script>`;
      const table = `<table><tr><td>Category</td><td>Pre IPO</td><td>Post IPO</td></tr><tr><td>Promoter &amp; Promoter Group</td><td>28.79%</td><td>16.94%</td></tr></table>`;
      const run = async (accepted: boolean, writeFails = false) => {
        const real = deps();
        return runPromoterHoldingCheck({
          ...real,
          triedRecently: async () => false,
          loadCandidates: async () => [await candidate()],
          listedUrl: async () => 'https://www.chittorgarh.com/ipo/holding-check/1/',
          fetchHtml: async () => page + table,
          pageIsOwn: async () => accepted,
          // The first write stores the refusal; the second, which marks the alarm as raised, is the one that fails.
          writeRefusal: writeFails
            ? async (c, r) => { if (r.some((x) => x.refusal.alarmed)) throw new Error('db connection lost'); await real.writeRefusal(c, r); }
            : real.writeRefusal,
        });
      };
      // The alert is never sent here: the digest must not depend on it (used day C4, cut name C4b).
      const digest = async () => {
        let body = '';
        await runAdminDigest({
          env: 'staging', now: new Date(), isClaimed: async () => false, claim: async () => {},
          send: (async (_s: string, _t: string, o: { body: string }) => { body = o.body; return { sent: true }; }) as never,
          loadQueueCounts: async () => [], loadEvents: async () => [],
          loadHoldingLines: (now) => refusedHoldingDigestLines(now, () => loadHoldingCandidates(db as never)),
        });
        return body;
      };
      await expect(run(false, true)).rejects.toThrow('db connection lost'); // C5
      expect(await digest()).toContain('od299-holding-test');
      await run(false);
      await run(false);
      expect(await digest()).toContain('od299-holding-test');
      await run(true);
      expect(await digest()).not.toContain('od299-holding-test');
    }
  );
});
