// Requirement 9.4 / OD-399: an exchange that states the same listing date has answered. Drives the REAL
// walk, consolidator and closed-listed job; only the source answers and the alarm transport are stubbed.
//   npx vitest run -c vitest.integration.config.ts tests/integration/listing-date-exchange-agrees.integration.test.ts
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql, eq } from 'drizzle-orm';

process.env.ENABLE_POLICY_WRITER = 'true';
process.env.ENABLE_FIELD_PLAN = 'true';
process.env.ENABLE_FIELD_PLAN_WALK = 'true';
process.env.ENABLE_DATA_CONSOLIDATION = 'true';
process.env.CONSOLIDATION_PERCENTAGE = '100';
process.env.ENABLE_SOURCE_TRACKING = 'true';
process.env.ENABLE_VERDICT_WRITER = 'true';

type Seg = 'MAINBOARD' | 'NSE_SME' | 'BSE_SME';
type Say = 'not-yet' | string;
const SEGMENTS: Seg[] = ['MAINBOARD', 'NSE_SME', 'BSE_SME'];
const day = (n: number) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
const LISTED_DAY = day(-1);
const PREFIX = 'w94-agree-';

describe.skipIf(!process.env.DATABASE_URL)('9.4: an exchange agreeing on the listing date counts as its answer', () => {
  let db: any, redis: any, schema: any, walkMod: any, depsMod: any, jobMod: any, adminWrite: any, ladder: any;
  let planRepo: any, orchestrator: any;
  let seq = 0;
  const claims = new Set<string>();

  const cleanup = async () => {
    await db.execute(sql`DELETE FROM ipos WHERE slug LIKE ${PREFIX + '%'}`);
    claims.clear();
  };

  beforeAll(async () => {
    const shared = await import('@ipodhan/shared');
    ({ db } = await import('@ipodhan/shared/db'));
    const current = ((await db.execute(sql`select current_database() as d`)) as any).rows[0].d;
    if (current !== 'ipodhan_test') throw new Error(`Refusing to run: connected to '${current}', not 'ipodhan_test'.`);
    schema = await import('../../../packages/shared/src/db/schema');
    redis = shared.getRedisClient();
    const { IpoFieldPlanRepository } = await import('../../../packages/shared/src/repositories/ipo-field-plan-repository');
    planRepo = new IpoFieldPlanRepository(db, redis);
    const { DataConsolidationOrchestrator } = await import('../../src/services/data-consolidation-orchestrator.js');
    orchestrator = new DataConsolidationOrchestrator(
      new shared.IPORepository(db, redis), new shared.FieldSourcesRepository(db, redis), new shared.DataConflictsRepository(db, redis), redis
    );
    walkMod = await import('../../src/services/field-plan-walk.js');
    depsMod = await import('../../src/services/field-plan-walk-deps.js');
    jobMod = await import('../../src/scheduler/jobs/closed-listed-witness-job.js');
    ladder = await import('../../../packages/shared/src/utils/ipo-status-ladder');
    adminWrite = await import('../../../packages/shared/src/services/admin-field-write');
  }, 60000);
  beforeEach(cleanup);
  afterAll(cleanup);

  async function ipo(seg: Seg, o: { close?: number; listingSource?: string | null; plan?: boolean; witnesses?: unknown[] } = {}) {
    const id = `00000000-0000-4000-8000-00000094a${String(++seq).padStart(3, '0')}`;
    const close = o.close ?? -3;
    const segment = seg === 'MAINBOARD' ? 'MAINBOARD' : 'SME';
    const exchanges = seg === 'MAINBOARD' ? '["NSE","BSE"]' : seg === 'NSE_SME' ? '["NSE"]' : '["BSE"]';
    const slug = `${PREFIX}${seq}`;
    await db.execute(sql`INSERT INTO ipos (id, company_name, slug, category, segment, offering_type, status, registrar, sector, open_date, close_date, listing_date, listing_exchanges)
      VALUES (${id}::uuid, ${slug}, ${slug}, ${segment}, ${segment}, 'IPO', 'CLOSED', 'R Ltd', 'S', ${day(close - 3)}, ${day(close)}, ${LISTED_DAY}, ${exchanges}::jsonb)`);
    const source = o.listingSource === undefined ? 'CHITTORGARH' : o.listingSource;
    if (source) {
      await db.insert(schema.fieldSources).values({
        ipoId: id, tableName: 'ipos', rowKey: '', fieldName: 'listingDate', source, confidence: 80,
        witnesses: o.witnesses ?? [{ source, value: LISTED_DAY, at: new Date().toISOString(), outcome: 'SUPPLIED' }],
      } as never);
    }
    if (o.plan !== false) {
      await db.insert(schema.ipoFieldPlan).values({
        ipoId: id, tableName: 'ipos', rowKey: '', fieldName: 'listing_date', rank1Source: seg === 'BSE_SME' ? 'BSE' : 'NSE',
        state: 'PENDING', manifestVersion: 2, nextDueAt: null,
      } as never);
    }
    return { id, slug };
  }

  const exchangeSays = (seg: Seg, say: Say): { NSE?: Say; BSE?: Say } =>
    seg === 'MAINBOARD' ? { NSE: say, BSE: say } : seg === 'NSE_SME' ? { NSE: say } : { BSE: say };
  const exchangeOf = (seg: Seg) => (seg === 'BSE_SME' ? 'BSE' : 'NSE');

  async function walk(id: string, say: { NSE?: Say; BSE?: Say }) {
    const fetcher = (s: Say | undefined) => async () =>
      s === undefined || s === 'not-yet' ? { outcome: 'NOT_AVAILABLE_YET' } : { outcome: 'SUPPLIED', value: s };
    await walkMod.walkFieldPlanForIPO(id, {
      fieldPlanRepository: planRepo,
      orchestrator,
      sourceFetchers: { NSE: fetcher(say.NSE), BSE: fetcher(say.BSE), CHITTORGARH: fetcher(LISTED_DAY) },
      ipoRepository: { findById: async (i: string) => (await db.select().from(schema.ipos).where(eq(schema.ipos.id, i)))[0] ?? null },
      ...depsMod.buildFieldPlanWalkHoldDeps(redis),
      // The production writer (index.ts, document-cycle.ts): without it the test cannot see a source take-over.
      trackWitnessVerdict: depsMod.buildFieldPlanWalkWitnessVerdictWriter(redis),
    }, { deadlineMs: Number.MAX_SAFE_INTEGER, now: () => 0 });
  }

  /** The real job and the real alarm SQL; returns only this file's IPOs. */
  async function alarmed(): Promise<string[]> {
    const out = await jobMod.runClosedListedWitnessJob({
      fetchNse: async () => [],
      fetchBse: async () => [],
      alert: {
        env: 'test',
        send: async () => ({ sent: true }),
        isClaimed: async (k: string) => claims.has(k),
        claim: async (k: string) => { claims.add(k); },
      },
    });
    return out.silentReported.filter((s: string) => s.startsWith(PREFIX));
  }

  async function stored(id: string) {
    return ((await db.execute(sql`SELECT i.listing_date::text AS date, p.state::text AS state, fs.source::text AS source, fs.witnesses, fs.updated_at
        FROM ipos i
        LEFT JOIN ipo_field_plan p ON p.ipo_id = i.id AND p.field_name = 'listing_date'
        LEFT JOIN field_sources fs ON fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name = 'listingDate' AND fs.row_key = ''
       WHERE i.id = ${id}::uuid`)) as any).rows[0];
  }
  const answersFrom = (witnesses: any[], source: string) => (witnesses ?? []).filter((w) => w.source === source && w.value);

  describe.each(SEGMENTS)('%s', (seg) => {
    it('same date: recorded as the exchange answer, row SUPPLIED, date and source unchanged, no alarm', async () => {
      const x = await ipo(seg);
      const before = await stored(x.id);
      await walk(x.id, exchangeSays(seg, LISTED_DAY));
      const row = await stored(x.id);
      expect(row.updated_at).toEqual(before.updated_at);
      expect(row.state).toBe('SUPPLIED');
      expect(row.date).toBe(LISTED_DAY);
      expect(row.source).toBe('CHITTORGARH');
      expect(answersFrom(row.witnesses, exchangeOf(seg))).toEqual([expect.objectContaining({ value: LISTED_DAY })]);
      expect(answersFrom(row.witnesses, 'CHITTORGARH')).toHaveLength(1);
      // OD-190: the exchange-stated date is now listing evidence, though its source label stays.
      expect(ladder.hasListingEvidence({
        today: day(0), status: 'CLOSED', closeDate: day(-3), openDate: day(-6), listingDate: LISTED_DAY,
        listingDateSource: row.source, listingDateWitnesses: row.witnesses, listingPrice: null,
      })).toBe(true);
      expect(await alarmed()).toEqual([]);
    });

    it('different date: the exchange date replaces it, no alarm', async () => {
      const x = await ipo(seg);
      await walk(x.id, exchangeSays(seg, day(0)));
      const row = await stored(x.id);
      expect(row).toMatchObject({ state: 'SUPPLIED', date: day(0), source: exchangeOf(seg) });
      expect(await alarmed()).toEqual([]);
    });

    it('exchange silent: date kept and the alarm names it once', async () => {
      const x = await ipo(seg);
      await walk(x.id, exchangeSays(seg, 'not-yet'));
      const row = await stored(x.id);
      expect(row).toMatchObject({ date: LISTED_DAY, source: 'CHITTORGARH' });
      expect(row.state).not.toBe('SUPPLIED');
      expect(await alarmed()).toEqual([x.slug]);
      expect(await alarmed()).toEqual([]);
    });
  });

  it('an admin value is kept, with its source, when the exchange states the same date', async () => {
    const x = await ipo('MAINBOARD', { listingSource: null, plan: false });
    const version = await adminWrite.readAdminFieldVersion(db, x.id, 'ipos', 'listingDate');
    const saved = await adminWrite.writeAdminFieldValue(db, {
      ipoId: x.id, tableName: 'ipos', fieldName: 'listingDate', value: day(-2), mode: { kind: 'typed', sourceNote: 'circular' },
      expectedVersion: version.version, actor: { name: 't', adminId: 't' }, entryPoint: 'test', overrideReason: 'test',
    });
    expect(saved.kind).toBe('OK');
    await db.insert(schema.ipoFieldPlan).values({
      ipoId: x.id, tableName: 'ipos', rowKey: '', fieldName: 'listing_date', rank1Source: 'NSE', state: 'PENDING', manifestVersion: 2, nextDueAt: null,
    } as never);
    await walk(x.id, exchangeSays('MAINBOARD', day(-2)));
    expect(await stored(x.id)).toMatchObject({ date: day(-2), source: 'ADMIN' });
    expect(await alarmed()).toEqual([]);
  });

  it('the same agreement again writes nothing (OD-73)', async () => {
    const x = await ipo('NSE_SME', { plan: false });
    const agree = () => orchestrator.consolidatedUpsertIPO({ id: x.id, companyName: x.slug, listingDate: LISTED_DAY }, 'NSE');
    await agree();
    const first = await stored(x.id);
    await agree();
    const second = await stored(x.id);
    expect(answersFrom(first.witnesses, 'NSE')).toHaveLength(1);
    expect(second).toEqual(first);
  });

  it('only the listing date records an agreeing exchange', async () => {
    const x = await ipo('NSE_SME', { plan: false });
    for (const fieldName of ['openDate', 'closeDate']) {
      await db.insert(schema.fieldSources).values({ ipoId: x.id, tableName: 'ipos', rowKey: '', fieldName, source: 'CHITTORGARH', confidence: 80 } as never);
    }
    const others = async () => ((await db.execute(sql`SELECT field_name, witnesses FROM field_sources
      WHERE ipo_id = ${x.id}::uuid AND field_name IN ('openDate', 'closeDate') ORDER BY field_name`)) as any).rows;
    await orchestrator.consolidatedUpsertIPO({ id: x.id, companyName: x.slug, listingDate: LISTED_DAY, openDate: day(-6), closeDate: day(-3) }, 'NSE');
    expect((await others()).map((r: any) => r.witnesses)).toEqual([null, null]);
    expect(answersFrom((await stored(x.id)).witnesses, 'NSE')).toHaveLength(1);
  });

  it('alarm SQL: an exchange witness with a value silences it; a valueless one and day 8 behave as stated', async () => {
    const cg = { source: 'CHITTORGARH', value: LISTED_DAY, outcome: 'SUPPLIED' };
    const answered = await ipo('MAINBOARD', { plan: false, witnesses: [cg, { source: 'BSE', value: LISTED_DAY, outcome: 'SUPPLIED' }] });
    const listOnly = await ipo('MAINBOARD', { plan: false, witnesses: [cg, { source: 'NSE', value: null, outcome: 'LISTED_ON_EXCHANGE' }] });
    const exchangeSourced = await ipo('BSE_SME', { plan: false, listingSource: 'BSE' });
    const daySeven = await ipo('NSE_SME', { plan: false, close: -7 });
    const dayEight = await ipo('NSE_SME', { plan: false, close: -8 });
    const rows = ((await db.execute(jobMod.silentListingSql(day(0)))) as any).rows.map((r: any) => r.slug).filter((s: string) => s.startsWith(PREFIX));
    expect(rows.sort()).toEqual([listOnly.slug, daySeven.slug].sort());
    expect(rows).not.toContain(answered.slug);
    expect(rows).not.toContain(exchangeSourced.slug);
    expect(rows).not.toContain(dayEight.slug);
  });
});
