// E-bse-same-day-dates: BSE can carry a same-day window (Utazzo's record read 24 to 24 Dec for a 28 to
// 30 Dec issue). The walk must take neither date from such a board row. A live IPO whose dates came from
// Chittorgarh is already protected by the consolidator's high-value hold; dates BSE set itself (an
// exchange may move its own timetable) and blank dates were not.
// Real walk, real DataConsolidationOrchestrator, real BSE fetcher, ipodhan_test; only the BSE HTTP calls are mocked.
// SKIPS when DATABASE_URL is not set.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import * as schema from '../../../packages/shared/src/db/schema';
import { IpoFieldPlanRepository } from '../../../packages/shared/src/repositories/ipo-field-plan-repository';
import { IPORepository } from '../../../packages/shared/src/repositories/ipo-repository';
import { FieldSourcesRepository } from '../../../packages/shared/src/repositories/field-sources-repository';
import { DataConflictsRepository } from '../../../packages/shared/src/repositories/data-conflicts-repository';

const board = vi.fn();
vi.mock('../../src/scrapers/bse-api-scraper.js', async () => ({
  ...(await vi.importActual<object>('../../src/scrapers/bse-api-scraper.js')),
  fetchBSEBoard: () => board(),
  fetchBSEDetail: async () => ({ ScripName: 'Same Day Window Limited' }),
}));

// Flags bake at import, so they are set before the dynamic imports below.
process.env.ENABLE_POLICY_WRITER = 'true';
process.env.ENABLE_FIELD_PLAN = 'true';
process.env.ENABLE_FIELD_PLAN_WALK = 'true';
process.env.ENABLE_DATA_CONSOLIDATION = 'true';
process.env.CONSOLIDATION_PERCENTAGE = '100';
process.env.ENABLE_SOURCE_TRACKING = 'true';

const DATABASE_URL = process.env.DATABASE_URL;
const IPO_ID = '00000000-0000-4000-8000-000000000b5e';

describe.skipIf(!DATABASE_URL)('walk: a BSE same-day window moves neither date', () => {
  let pool: Pool;
  let redis: Redis;
  let db: ReturnType<typeof drizzle>;
  let run: () => Promise<unknown>;

  const clean = async () => {
    await db.delete(schema.ipoFieldPlan).where(eq(schema.ipoFieldPlan.ipoId, IPO_ID));
    await db.delete(schema.fieldSources).where(eq(schema.fieldSources.ipoId, IPO_ID));
    await db.delete(schema.ipos).where(eq(schema.ipos.id, IPO_ID));
    const keys = await redis.keys(`*${IPO_ID}*`);
    if (keys.length > 0) await redis.del(...keys);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 4, options: '-c timezone=UTC' });
    const current = (await pool.query('select current_database()')).rows[0].current_database;
    if (current !== 'ipodhan_test') throw new Error(`Refusing to run against '${current}'`);
    db = drizzle(pool, { schema });
    redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379/15');

    const { DataConsolidationOrchestrator } = await import('../../src/services/data-consolidation-orchestrator.js');
    const { walkFieldPlanForIPO } = await import('../../src/services/field-plan-walk.js');
    const { buildBseFetcher, BseFieldFetcherState } = await import('../../src/services/field-plan-walk-bse-fetcher.js');
    const ipoRepository = new IPORepository(db as never, redis as never);
    const orchestrator = new DataConsolidationOrchestrator(
      ipoRepository,
      new FieldSourcesRepository(db as never, redis as never),
      new DataConflictsRepository(db as never, redis as never),
      redis as never
    );
    const findById = async (id: string) =>
      (await db.select().from(schema.ipos).where(eq(schema.ipos.id, id)))[0] ?? null;
    run = () =>
      walkFieldPlanForIPO(
        IPO_ID,
        {
          fieldPlanRepository: new IpoFieldPlanRepository(db as never, redis as never),
          orchestrator: orchestrator as never,
          sourceFetchers: {
            BSE: buildBseFetcher({ ipoRepository: { findById } as never, isBseCapable: () => true }, new BseFieldFetcherState()),
          },
          ipoRepository: { findById } as never,
          resolvePolicy: (async () => ({
            ranks: ['BSE'],
            documentType: undefined,
            origin: { kind: 'registry' as const, version: 1 },
            na: false,
          })) as never,
        },
        { deadlineMs: Number.MAX_SAFE_INTEGER, now: () => 0 }
      );
  });

  const seed = async (heldBy: 'CHITTORGARH' | 'BSE' | 'NOBODY') => {
    await clean();
    const held = heldBy !== 'NOBODY';
    await db.insert(schema.ipos).values({
      id: IPO_ID,
      companyName: 'Same Day Window Limited',
      slug: 'same-day-window-limited',
      segment: 'SME',
      offeringType: 'IPO',
      listingExchanges: ['BSE'],
      status: 'UPCOMING',
      openDate: held ? '2026-12-28' : null,
      closeDate: held ? '2026-12-30' : null,
    } as never);
    for (const [fieldName, column] of [['open_date', 'openDate'], ['close_date', 'closeDate']]) {
      await db.insert(schema.ipoFieldPlan).values({
        ipoId: IPO_ID, tableName: 'ipos', rowKey: '', fieldName, rank1Source: 'BSE',
        state: 'PENDING', manifestVersion: 1, nextDueAt: null,
      } as never);
      if (held) {
        await db.insert(schema.fieldSources).values({
          ipoId: IPO_ID, tableName: 'ipos', rowKey: '', fieldName: column, source: heldBy, confidence: 100,
        } as never);
      }
    }
  };

  afterAll(async () => {
    await clean();
    await pool.end();
    await redis.quit();
  });

  const boardRow = (start: string, end: string | null) => [
    { Scrip_name: 'Same Day Window Limited', IPO_NO: 8177, Start_Dt: start, End_Dt: end, IR_flag: 'IPO', Status: 'L' },
  ];
  const stored = async () =>
    (await db.select({ open: schema.ipos.openDate, close: schema.ipos.closeDate, status: schema.ipos.status })
      .from(schema.ipos).where(eq(schema.ipos.id, IPO_ID)))[0];

  const bad = [
    ['same day', '2026-12-24T00:00:00', '2026-12-24T00:00:00'],
    ['close before open', '2026-12-24T00:00:00', '2026-12-23T00:00:00'],
    ['no close date', '2026-12-24T00:00:00', null],
  ] as const;

  describe.each(['CHITTORGARH', 'BSE'] as const)('stored 28 to 30 Dec from %s', (heldBy) => {
    it.each(bad)('%s: dates and status stay as they were', async (_name, start, end) => {
      await seed(heldBy);
      board.mockResolvedValue(boardRow(start, end));
      await run();
      expect(await stored()).toEqual({ open: '2026-12-28', close: '2026-12-30', status: 'UPCOMING' });
    });
  });

  it.each(bad)('blank dates, %s: nothing is written', async (_name, start, end) => {
    await seed('NOBODY');
    board.mockResolvedValue(boardRow(start, end));
    await run();
    expect(await stored()).toEqual({ open: null, close: null, status: 'UPCOMING' });
  });

  it('control: BSE still moves its own window (a postponement)', async () => {
    await seed('BSE');
    board.mockResolvedValue(boardRow('2026-12-29T00:00:00', '2026-12-31T00:00:00'));
    await run();
    expect(await stored()).toMatchObject({ open: '2026-12-29', close: '2026-12-31' });
  });
});
