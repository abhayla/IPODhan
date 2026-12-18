// implements: R-285, R-294
// E-timeline-reread-stage-gate (ARCH-3), OD-171 amended: a change to a WEBSITE reader's answer logic re-asks the rows the
// old reader settled. REAL claim SQL + REAL walk on ipodhan_test; the website rank is a stub fetcher standing for the fixed reader.
//
// The class: a plan row in EXHAUSTED / CHECK_FAILED / NOT_AVAILABLE_YET last attempted BEFORE the reader for its field was
// fixed. EXHAUSTED is terminal (next_due_at NULL) and no leg offered it again, so a reader fix never reached the rows the old
// reader had settled "not here" (prod 2026-12-18: Sobo Films and Meta Tech still "Refunds Initiated TBD" after PR 1910).
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { eq, sql } from 'drizzle-orm';
import * as schema from '../../../packages/shared/src/db/schema';
import { IpoFieldPlanRepository } from '../../../packages/shared/src/repositories/ipo-field-plan-repository';
import { IPORepository } from '../../../packages/shared/src/repositories/ipo-repository';
import { FieldSourcesRepository } from '../../../packages/shared/src/repositories/field-sources-repository';
import { DataConflictsRepository } from '../../../packages/shared/src/repositories/data-conflicts-repository';
import type { FieldFetcher } from '../../src/services/field-plan-walk.js';
import { buildDocFetcherChangeReask, FIELD_READER_LOGIC_SINCE } from '../../src/services/extractor-version-floors.js';

process.env.ENABLE_FIELD_PLAN = 'true';
process.env.ENABLE_FIELD_PLAN_WALK = 'true';
process.env.ENABLE_DATA_CONSOLIDATION = 'true';
process.env.CONSOLIDATION_PERCENTAGE = '100';
process.env.ENABLE_SOURCE_TRACKING = 'true';

const IPO = '00000000-0000-4000-8000-000000188a01';
const SLUG = 'zzq188-reader-change-reask-testco';
const HOUR = 3_600_000;
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] };

describe('a website-reader fix re-asks rows the old reader settled, once (ipodhan_test)', () => {
  let db: Awaited<ReturnType<typeof getTestDb>>;
  let planRepo: IpoFieldPlanRepository;
  let orchestrator: any;
  let walk: typeof import('../../src/services/field-plan-walk.js').walkFieldPlanForIPO;
  let readerChange: ReturnType<typeof buildDocFetcherChangeReask>;

  async function cleanup() {
    await db.delete(schema.ipoFieldPlan).where(eq(schema.ipoFieldPlan.ipoId, IPO));
    await db.delete(schema.fieldSources).where(eq(schema.fieldSources.ipoId, IPO));
    await db.delete(schema.dataConflicts).where(eq(schema.dataConflicts.ipoId, IPO));
    await db.delete(schema.auditLogs).where(eq(schema.auditLogs.ipoId, IPO));
    await db.delete(schema.ipos).where(eq(schema.ipos.id, IPO));
  }

  beforeAll(async () => {
    db = await getTestDb();
    const { DataConsolidationOrchestrator } = await import('../../src/services/data-consolidation-orchestrator.js');
    ({ walkFieldPlanForIPO: walk } = await import('../../src/services/field-plan-walk.js'));
    const fieldSources = new FieldSourcesRepository(db as never, noRedis as never);
    const ipoRepository = new IPORepository(db as never, noRedis as never);
    orchestrator = new DataConsolidationOrchestrator(ipoRepository, fieldSources, new DataConflictsRepository(db as never, noRedis as never), null);
    planRepo = new IpoFieldPlanRepository(db as never, noRedis as never);
  }, 60000);

  afterAll(async () => {
    if (db) await cleanup();
    await cleanupTestDb();
  }, 60000);

  beforeEach(async () => {
    await cleanup();
    // The reader for ipos.lot_size "was fixed" one hour ago.
    readerChange = buildDocFetcherChangeReask({}, undefined, { 'ipos.lot_size': new Date(Date.now() - HOUR).toISOString() });
    await db.insert(schema.ipos).values({
      id: IPO, companyName: 'Zzq188 Reader Change Reask Testco Limited', slug: SLUG,
      segment: 'MAINBOARD', offeringType: 'IPO', status: 'OPEN', sector: 'Technology',
    } as never);
  });

  const budget = () => ({ deadlineMs: Number.MAX_SAFE_INTEGER, now: () => 0 });
  const fixedReader: FieldFetcher = async () => ({ outcome: 'SUPPLIED', value: 70 }) as never;
  function deps(over: Record<string, unknown> = {}) {
    return {
      fieldPlanRepository: planRepo as never,
      orchestrator,
      sourceFetchers: { CHITTORGARH: fixedReader },
      ipoRepository: {
        findById: async (id: string) => (await db.select().from(schema.ipos).where(eq(schema.ipos.id, id)))[0] ?? null,
      } as never,
      resolvePolicy: (async () => ({ ranks: ['CHITTORGARH'], documentType: null, origin: { kind: 'registry', version: 2 }, na: false })) as never,
      fetcherChange: readerChange,
      ...over,
    };
  }
  async function seedPlan(fieldName: string, state: string, agoMs: number) {
    const last = new Date(Date.now() - agoMs).toISOString();
    const [row] = await db.insert(schema.ipoFieldPlan).values({
      ipoId: IPO, tableName: 'ipos', rowKey: '', fieldName,
      rank1Source: 'CHITTORGARH', state, manifestVersion: 2, nextDueAt: null, attempts: 3,
    } as never).returning({ id: schema.ipoFieldPlan.id });
    await db.execute(sql`UPDATE ipo_field_plan SET last_attempt_at = ${last}::timestamp WHERE id = ${row.id}::uuid`);
    return row.id;
  }
  async function plan(id: string) {
    return (await db.select().from(schema.ipoFieldPlan).where(eq(schema.ipoFieldPlan.id, id)))[0];
  }

  it('an EXHAUSTED row attempted before the reader fix is re-asked and supplied', async () => {
    const id = await seedPlan('lot_size', 'EXHAUSTED', 2 * HOUR);
    const result = await walk(IPO, deps() as never, budget());
    expect(result.fieldsAttempted).toBe(1);
    expect((await plan(id)).state).toBe('SUPPLIED');
    const [ipo] = await db.select().from(schema.ipos).where(eq(schema.ipos.id, IPO));
    expect(Number(ipo.lotSize)).toBe(70);
  }, 60000);

  it('no loop: a row the reader answered after the fix is not offered again', async () => {
    const id = await seedPlan('lot_size', 'EXHAUSTED', 2 * HOUR);
    await walk(IPO, deps() as never, budget());
    await db.execute(sql`UPDATE ipo_field_plan SET state = 'EXHAUSTED' WHERE id = ${id}::uuid`);
    expect((await walk(IPO, deps() as never, budget())).fieldsAttempted).toBe(0);
  }, 60000);

  it('a row last attempted AFTER the reader fix is not offered', async () => {
    await seedPlan('lot_size', 'EXHAUSTED', HOUR / 2);
    expect((await walk(IPO, deps() as never, budget())).fieldsAttempted).toBe(0);
  }, 60000);

  it('a field with no recorded reader change is never re-opened (fail closed)', async () => {
    await seedPlan('price_range_min', 'EXHAUSTED', 2 * HOUR);
    expect((await walk(IPO, deps() as never, budget())).fieldsAttempted).toBe(0);
  }, 60000);

  it('a SUPPLIED row is never re-opened by a reader change', async () => {
    await seedPlan('lot_size', 'SUPPLIED', 2 * HOUR);
    expect((await walk(IPO, deps() as never, budget())).fieldsAttempted).toBe(0);
  }, 60000);

  it('the production table names the refund and credit date fields', () => {
    expect(Object.keys(FIELD_READER_LOGIC_SINCE)).toEqual(
      expect.arrayContaining(['ipo_details.initiation_of_refunds_date', 'ipo_details.credit_of_shares_date', 'ipo_details.basis_of_allotment_date'])
    );
  });
});
