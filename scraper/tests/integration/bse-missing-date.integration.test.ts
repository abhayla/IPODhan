import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, inArray } from 'drizzle-orm';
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
const NEW_NAME = 'Zzqbsefresh Textiles Limited';

let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;

describe.skipIf(!process.env.DATABASE_URL)('BSE record without dates (ipodhan_test)', () => {
  const clean = () => db.delete(schema.ipos).where(inArray(schema.ipos.companyName, [NAME, NEW_NAME]));
  beforeAll(async () => {
    pool = createUtcPool({ ...resolveTestPoolTarget(), max: 2 });
    db = drizzle(pool, { schema });
    await clean();
  });
  afterAll(async () => {
    if (db) await clean();
    await pool?.end();
  });

  const bse = async (start: string, end: string, extra: { name?: string; ipoNo?: number; notes?: string } = {}) => {
    const { mapBSEToScrapedIPO } = await import('../../src/scrapers/bse-api-scraper');
    const name = extra.name ?? NAME;
    const ipoNo = extra.ipoNo ?? 999001;
    return mapBSEToScrapedIPO(
      { Scrip_name: name, Start_Dt: start, End_Dt: end, Status: 'L', IR_flag: 'IPO', IR_FLAG_FULL: 'Book Building', IPO_NO: ipoNo, Scrip_cd: ipoNo },
      { IPO_NO: String(ipoNo), ScripName: name, Price_Band: '90.00-95.00', Market_Lot: '150', Issue_Size_No_of_shares: '4000000', Notes: extra.notes } as never
    );
  };
  const process = async (record: unknown) => {
    const { BSEScraperOrchestratorV2 } = await import('../../src/scrapers/bse-scraper-orchestrator-v2');
    const orchestrator = new BSEScraperOrchestratorV2() as any;
    orchestrator.initializeServices();
    const result = { errors: [] as string[], fieldsConsolidated: 0, conflictsDetected: 0, avgConsolidationTimeMs: 0, iposProcessed: 0 };
    const outcome = await orchestrator.processIPO(record, [], result);
    return { outcome, errors: result.errors };
  };
  const rowOf = async (name = NAME) => (await db.select().from(schema.ipos).where(eq(schema.ipos.companyName, name)))[0];
  const seed = async (status: string, dates: (string | null)[], statusSource?: 'CHITTORGARH' | 'NSE' | 'BSE') => {
    await clean();
    const [row] = await db.insert(schema.ipos).values({ companyName: NAME, slug: 'zzqbsenodate-industries-ltd', segment: 'MAINBOARD', offeringType: 'IPO', status: status as never, listingExchange: 'BSE', openDate: dates[0], closeDate: dates[1] }).returning();
    if (statusSource) await db.insert(schema.fieldSources).values({ ipoId: row.id, tableName: 'ipos', rowKey: '', fieldName: 'status', source: statusSource });
  };

  const noWindow = [['', ''], ['TBA', '2026-02-31T00:00:00'], [`${day(3)}T00:00:00`, ''], ['', `${day(5)}T00:00:00`]];

  it.each([
    { stored: [day(3), day(5)], label: 'keeps the stored dates' },
    { stored: [null, null], label: 'leaves undated dates undated' },
  ])('$label, and never writes today', async ({ stored }) => {
    await seed('UPCOMING', stored);
    for (const [start, end] of [['', ''], ['TBA', '2026-02-31T00:00:00']]) {
      expect((await process(await bse(start, end))).errors).toEqual([]);
      const row = await rowOf();
      expect([row.openDate, row.closeDate]).toEqual(stored);
    }
  });

  it.each(
    (['OPEN', 'CLOSED', 'LISTED', 'POSTPONED', 'WITHDRAWN'] as const).flatMap((status) =>
      ([undefined, 'CHITTORGARH', 'BSE'] as const).map((source) => ({ status, source, label: source ?? 'no recorded source' }))
    )
  )('a record without a full window leaves a stored $status ($label) as it is', async ({ status, source }) => {
    await seed(status, [null, null], source);
    for (const [start, end] of noWindow) {
      // A one-date record may fill the stored date; the status is what must not move.
      // A WITHDRAWN row is not matched again (OD-83); the create that follows is refused for want of a segment.
      const { errors } = await process(await bse(start, end));
      if (status !== 'WITHDRAWN') expect(errors).toEqual([]);
      expect((await rowOf()).status).toBe(status);
    }
  });

  it('a stated withdrawal still sets the status when the record has no dates', async () => {
    await seed('OPEN', [null, null]);
    await process(await bse('', '', { notes: 'The issue has been withdrawn.' }));
    expect((await rowOf()).status).toBe('WITHDRAWN');
  });

  it('a record without a status that matches no IPO creates no row, is counted and does not stop the run', async () => {
    await seed('OPEN', [null, null]);
    const { BSEScraperOrchestratorV2 } = await import('../../src/scrapers/bse-scraper-orchestrator-v2');
    const orchestrator = new BSEScraperOrchestratorV2() as any;
    const ipos = [await bse('', '', { name: NEW_NAME, ipoNo: 999002 }), await bse('', '')];
    expect(ipos.map((ipo) => ipo.status)).toEqual([undefined, undefined]);
    orchestrator.scrapeData = async () => ({ ipos, subscriptions: [] });
    const result = await orchestrator.run();
    expect(await rowOf(NEW_NAME)).toBeUndefined();
    expect([result.iposFailed, result.iposInserted, result.iposUpdated]).toEqual([1, 0, 1]);
    // The repository's segment guard refuses it, before any insert reaches the database.
    expect(result.errors).toEqual([expect.stringContaining('may not be created without a segment')]);
    expect(await rowOf()).toMatchObject({ status: 'OPEN', lotSize: 150 });
  });
});
