import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

/**
 * E-cg-new-row-no-dates: a new IPO first read from Chittorgarh was stored without open and close date,
 * which only arrived with the next Chittorgarh read, hours later. Driven through the regular step.
 */
const noRedis = vi.hoisted(() => {
  Object.assign(process.env, { ENABLE_DATA_CONSOLIDATION: 'true', CONSOLIDATION_PERCENTAGE: '100', ENABLE_SOURCE_TRACKING: 'true', ENABLE_CONFLICT_DETECTION: 'true' });
  return { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] };
});
vi.mock('@ipodhan/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ipodhan/shared')>()),
  getRedisClient: () => noRedis,
}));

const day = (offset: number) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);
const CASES = [
  { board: 'MAINBOARD', name: 'Zzqcgdmain Industries Limited', status: 'UPCOMING', open: 3, close: 5 },
  { board: 'SME', name: 'Zzqcgdsme Industries Limited', status: 'OPEN', open: -1, close: 2 },
] as const;

let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;

describe.skipIf(!process.env.DATABASE_URL)('a new Chittorgarh IPO has its dates from the first read (ipodhan_test)', () => {
  const clean = async () => {
    for (const c of CASES) await db.delete(schema.ipos).where(eq(schema.ipos.companyName, c.name));
  };
  beforeAll(async () => {
    pool = createUtcPool({ ...resolveTestPoolTarget(), max: 2 });
    db = drizzle(pool, { schema });
    await clean();
  });
  afterAll(async () => {
    if (db) await clean();
    await pool?.end();
  });

  it.each(CASES)('$board $status', async (c) => {
    const { ChittorgarhScraperOrchestratorV2 } = await import('../../src/scrapers/chittorgarh-orchestrator-v2');
    const orchestrator = new ChittorgarhScraperOrchestratorV2() as any;
    orchestrator.initializeServices();
    orchestrator.restrictToStatuses(['UPCOMING', 'OPEN']);
    const result = { errors: [] as string[], fieldsConsolidated: 0, conflictsDetected: 0, avgConsolidationTimeMs: 0 };
    await orchestrator.processIPO(
      { dataSource: 'CHITTORGARH', companyName: c.name, segment: c.board, offeringType: 'IPO', status: c.status, openDate: day(c.open), closeDate: day(c.close), priceRangeMin: 90, priceRangeMax: 95, lotSize: c.board === 'SME' ? 1200 : 150 },
      [],
      result
    );
    expect(result.errors).toEqual([]);
    const [row] = await db.select().from(schema.ipos).where(eq(schema.ipos.companyName, c.name));
    expect({ openDate: row.openDate, closeDate: row.closeDate, status: row.status }).toEqual({ openDate: day(c.open), closeDate: day(c.close), status: c.status });
    for (const fieldName of ['openDate', 'closeDate']) {
      const [sourced] = await db.select().from(schema.fieldSources).where(and(eq(schema.fieldSources.ipoId, row.id), eq(schema.fieldSources.fieldName, fieldName)));
      expect(sourced?.source).toBe('CHITTORGARH');
    }
  });
});
