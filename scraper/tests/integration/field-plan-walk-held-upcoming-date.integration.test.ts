import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { sql, eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import * as schema from '../../../packages/shared/src/db/schema';
import { IpoFieldPlanRepository } from '../../../packages/shared/src/repositories/ipo-field-plan-repository';
import { writeAdminFieldValue, readAdminFieldVersion } from '../../../packages/shared/src/services/admin-field-write';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import type { FieldPlanWalkOrchestrator } from '../../src/services/field-plan-walk.js';

/**
 * E-held-date-late-exchange (requirement 8.3, cases C9, C10, D5): an admin-held date is asked once at every
 * data job (UPCOMING any date; OPEN and recently closed: the listing date), whatever state its plan row is
 * in, so a date the exchange publishes later replaces the admin's. Real admin save, real walk, real override; only the exchange answer is faked.
 */
process.env.ENABLE_VERDICT_WRITER = 'true';

const IPO_ID = '00000000-0000-4000-8000-00000000c9d8';
const STORED = '2027-01-05';
const ADMIN = '2027-01-07';
const LATER = '2027-01-11';

describe.skipIf(!process.env.DATABASE_URL)('an admin-held date is asked at every data job (ipodhan_test)', () => {
  let db: Awaited<ReturnType<typeof getTestDb>>;
  let redis: Redis;
  let planRepo: IpoFieldPlanRepository;
  let walkModule: typeof import('../../src/services/field-plan-walk.js');
  let depsModule: typeof import('../../src/services/field-plan-walk-deps.js');
  let asked = 0;

  async function cleanup() {
    await db.execute(sql`DELETE FROM ipos WHERE id = ${IPO_ID}::uuid`);
    const keys = await redis.keys(`*${IPO_ID}*`);
    if (keys.length > 0) await redis.del(...keys);
  }

  beforeAll(async () => {
    db = await getTestDb();
    redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379/15');
    planRepo = new IpoFieldPlanRepository(db as never, redis as never);
    walkModule = await import('../../src/services/field-plan-walk.js');
    depsModule = await import('../../src/services/field-plan-walk-deps.js');
  }, 60000);

  afterAll(async () => {
    if (db) await cleanup();
    await redis?.quit();
    await cleanupTestDb();
  });

  beforeEach(async () => {
    asked = 0;
    await cleanup();
  });

  const COLUMN = { closeDate: 'close_date', listingDate: 'listing_date', issueSize: 'issue_size' } as const;
  type Said = { outcome: 'NOT_AVAILABLE_YET'; recordBlank?: true };

  async function heldIpo(status: string, field: keyof typeof COLUMN = 'closeDate', said?: Said) {
    await db.execute(sql`
      INSERT INTO ipos (id, company_name, slug, category, segment, offering_type, status, registrar, sector, open_date, close_date, listing_exchanges)
      VALUES (${IPO_ID}::uuid, 'Held Upcoming Date Limited', 'held-upcoming-date-ipo', 'MAINBOARD', 'MAINBOARD', 'IPO', ${status},
              'Proof Registrar Ltd', 'Proof', '2026-12-29', ${STORED}, '["NSE"]'::jsonb)`);
    const at = new Date('2026-12-20T05:00:00Z');
    await db.insert(schema.fieldSources).values({
      ipoId: IPO_ID, tableName: 'ipos', rowKey: '', fieldName: field, source: said ? 'CHITTORGARH' : 'NSE', confidence: 100,
      witnesses: [said ? { source: 'NSE', value: null, at: at.toISOString(), ...said } : { source: 'NSE', value: STORED, at: at.toISOString(), outcome: 'SUPPLIED' }],
      updatedAt: at, createdAt: at,
    } as never);
    const version = await readAdminFieldVersion(db as never, IPO_ID, 'ipos', field);
    const saved = await writeAdminFieldValue(db as never, {
      ipoId: IPO_ID, tableName: 'ipos', fieldName: field, value: field === 'issueSize' ? '1230000000' : ADMIN,
      mode: { kind: 'typed', sourceNote: 'circular p1' }, expectedVersion: version!.version,
      actor: { name: 'held-upcoming-admin', adminId: 'held-upcoming' }, entryPoint: 'test', overrideReason: 'proof',
    } as never);
    expect(saved.kind, JSON.stringify(saved)).toBe('OK');
    // The exchange supplied this date before the admin corrected it, so its plan row is SUPPLIED.
    await db.insert(schema.ipoFieldPlan).values({
      ipoId: IPO_ID, tableName: 'ipos', rowKey: '', fieldName: COLUMN[field],
      rank1Source: 'NSE', state: 'SUPPLIED', chosenSource: 'NSE', manifestVersion: 2, nextDueAt: null,
    } as never);
  }

  async function walk(answer: string | Said) {
    const refuse = async () => {
      throw new Error('a held field must never reach the writer');
    };
    await walkModule.walkFieldPlanForIPO(IPO_ID, {
      fieldPlanRepository: planRepo as never,
      orchestrator: { consolidatedUpsertIPO: refuse, consolidatedUpsertChildRows: refuse } as unknown as FieldPlanWalkOrchestrator,
      sourceFetchers: { NSE: async () => { asked += 1; return typeof answer === 'string' ? { outcome: 'SUPPLIED', value: answer } : answer; } } as never,
      ipoRepository: { findById: async (id: string) => (await db.select().from(schema.ipos).where(eq(schema.ipos.id, id)))[0] ?? null } as never,
      resolvePolicy: (async () => ({ ranks: ['NSE'], documentType: null, origin: { kind: 'registry' as const, version: 2 }, na: false })) as never,
      ...depsModule.buildFieldPlanWalkHoldDeps(redis as never),
    }, { deadlineMs: Number.MAX_SAFE_INTEGER, now: () => 0 });
  }

  const nextDataJob = () => db.execute(sql`UPDATE ipo_field_plan SET last_attempt_at = now() - interval '1 day' WHERE ipo_id = ${IPO_ID}::uuid`);
  const stored = async () =>
    ((await db.execute(sql`SELECT close_date::text AS v FROM ipos WHERE id = ${IPO_ID}::uuid`)).rows[0] as { v: string }).v;
  const overrides = async () =>
    (await db.execute(sql`SELECT 1 FROM audit_logs WHERE ipo_id = ${IPO_ID}::uuid AND action_type = 'Exchange Override'`)).rows.length;

  it('keeps the admin date on the same answer, asks once per data job, and replaces it when the exchange moves', async () => {
    await heldIpo('UPCOMING');
    await walk(STORED);
    expect(asked).toBe(1);
    expect(await stored()).toBe(ADMIN);
    await walk(LATER); // same data job: not asked again
    expect(asked).toBe(1);
    await nextDataJob();
    await walk(LATER);
    expect(asked).toBe(2);
    expect(await stored()).toBe(LATER);
    expect(await overrides()).toBe(1);
    await nextDataJob();
    await walk(LATER); // released: a normal SUPPLIED row again, never asked
    expect(asked).toBe(2);
    expect(await overrides()).toBe(1);
  }, 60000);

  it('a held field that is not a date gets no extra read (OD-65)', async () => {
    await heldIpo('UPCOMING', 'issueSize');
    await walk(LATER);
    expect(asked).toBe(0);
  }, 60000);

  it.each([
    ['OPEN', 0, 1],
    ['CLOSED', 7, 1],
    ['CLOSED', 8, 0],
  ])('held listing date on a %s IPO closed %i days ago: %i read', async (status, daysAgo, reads) => {
    await heldIpo(status, 'listingDate');
    await db.execute(sql`UPDATE ipos SET close_date = (now() AT TIME ZONE 'Asia/Kolkata')::date - ${daysAgo}::int WHERE id = ${IPO_ID}::uuid`);
    await walk(LATER);
    expect(asked).toBe(reads);
    expect(await overrides()).toBe(reads);
  }, 60000);

  it('a held close date on an OPEN IPO is left to the 30-minute job', async () => {
    await heldIpo('OPEN');
    await walk(LATER);
    expect(asked).toBe(0);
  }, 60000);

  it('own record read with a blank date before the save: a later date replaces; a blank again keeps', async () => {
    await heldIpo('UPCOMING', 'closeDate', { outcome: 'NOT_AVAILABLE_YET', recordBlank: true });
    await walk({ outcome: 'NOT_AVAILABLE_YET', recordBlank: true });
    expect(await stored()).toBe(ADMIN);
    await nextDataJob();
    await walk(LATER);
    expect(await stored()).toBe(LATER);
    expect(await overrides()).toBe(1);
  }, 60000);

  it('not found before the save (unknown): the first date is only recorded, a later different one replaces (OD-145)', async () => {
    await heldIpo('UPCOMING', 'closeDate', { outcome: 'NOT_AVAILABLE_YET' });
    await walk(LATER);
    expect(await stored()).toBe(ADMIN);
    await nextDataJob();
    await walk('2027-01-12');
    expect(await stored()).toBe('2027-01-12');
  }, 60000);

  it('a LISTED IPO gets no extra read', async () => {
    await heldIpo('LISTED');
    await walk(LATER);
    expect(asked).toBe(0);
    expect(await stored()).toBe(ADMIN);
  }, 60000);
});
