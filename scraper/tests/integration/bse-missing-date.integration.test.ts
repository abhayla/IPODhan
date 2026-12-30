import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

/** E-bse-missing-date-today: a BSE record without dates stores no date and blanks none (2A.3, D25). */
const noRedis = vi.hoisted(() => {
  Object.assign(process.env, { ENABLE_DATA_CONSOLIDATION: 'true', CONSOLIDATION_PERCENTAGE: '100', ENABLE_SOURCE_TRACKING: 'true', ENABLE_CONFLICT_DETECTION: 'true' });
  return { eval: async () => 1, get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] };
});
vi.mock('@ipodhan/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ipodhan/shared')>()),
  getRedisClient: () => noRedis,
}));

const day = (offset: number) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);
const NAME = 'Zzqbsenodate Industries Limited';

let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;

describe.skipIf(!process.env.DATABASE_URL)('BSE record without dates (ipodhan_test)', () => {
  const clean = () => db.delete(schema.ipos).where(eq(schema.ipos.companyName, NAME));
  beforeAll(async () => {
    pool = createUtcPool({ ...resolveTestPoolTarget(), max: 2 });
    db = drizzle(pool, { schema });
    await clean();
  });
  afterAll(async () => {
    if (db) await clean();
    await pool?.end();
  });

  it.each([
    { stored: [day(3), day(5)], label: 'keeps the stored dates' },
    { stored: [null, null], label: 'leaves undated dates undated' },
  ])('$label, and never writes today', async ({ stored }) => {
    await clean();
    await db.insert(schema.ipos).values({ companyName: NAME, slug: 'zzqbsenodate-industries-ltd', segment: 'MAINBOARD', offeringType: 'IPO', status: 'UPCOMING', listingExchange: 'BSE', openDate: stored[0], closeDate: stored[1] });
    const { BSEScraperOrchestratorV2 } = await import('../../src/scrapers/bse-scraper-orchestrator-v2');
    const { mapBSEToScrapedIPO } = await import('../../src/scrapers/bse-api-scraper');
    const orchestrator = new BSEScraperOrchestratorV2() as any;
    orchestrator.initializeServices();
    const read = async (start: string, end: string) => {
      const result = { errors: [] as string[], fieldsConsolidated: 0, conflictsDetected: 0, avgConsolidationTimeMs: 0 };
      await orchestrator.processIPO(
        mapBSEToScrapedIPO(
          { Scrip_name: NAME, Start_Dt: start, End_Dt: end, Status: 'L', IR_flag: 'IPO', IR_FLAG_FULL: 'Book Building', IPO_NO: 999001, Scrip_cd: 999001 },
          { IPO_NO: '999001', ScripName: NAME, Price_Band: '90.00-95.00', Market_Lot: '150', Issue_Size_No_of_shares: '4000000' } as never
        ),
        [],
        result
      );
      expect(result.errors).toEqual([]);
      const [row] = await db.select().from(schema.ipos).where(eq(schema.ipos.companyName, NAME));
      return row;
    };

    for (const [start, end] of [['', ''], ['TBA', '2026-02-31T00:00:00']]) {
      const row = await read(start, end);
      expect([row.openDate, row.closeDate]).toEqual(stored);
    }
  });
});
