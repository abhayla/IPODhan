import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

/**
 * Requirement 6.10: where two sources differ on the allotment or listing date, the admin list holds one
 * row while they differ. The shown source repeating its own date is not agreement, so the row must stay.
 */
const noRedis = vi.hoisted(() => {
  Object.assign(process.env, { ENABLE_DATA_CONSOLIDATION: 'true', CONSOLIDATION_PERCENTAGE: '100', ENABLE_SOURCE_TRACKING: 'true', ENABLE_CONFLICT_DETECTION: 'true', LOG_LEVEL: 'silent' });
  return { eval: async () => 1, get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] };
});
vi.mock('@ipodhan/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ipodhan/shared')>()),
  getRedisClient: () => noRedis,
}));

const day = (offset: number) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);
const BASE = { openDate: day(-6), closeDate: day(-4), allotmentDate: day(-3), listingDate: day(0) };
const OTHER = { allotmentDate: day(-2), listingDate: day(2) };

let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
const orchestrators: Record<string, any> = {};

async function read(source: 'NSE' | 'CHITTORGARH', name: string, dates: Record<string, string>) {
  const result = { errors: [] as string[], fieldsConsolidated: 0, conflictsDetected: 0, avgConsolidationTimeMs: 0 };
  await orchestrators[source].processIPO(
    { dataSource: source, offeringType: 'IPO', priceRangeMin: 90, priceRangeMax: 95, companyName: name, segment: 'SME', lotSize: 1200, status: 'CLOSED', listingExchange: 'NSE', ...dates },
    [],
    result
  );
  expect(result.errors).toEqual([]);
}

describe.skipIf(!process.env.DATABASE_URL)('a differing date stays on the admin list (ipodhan_test)', () => {
  beforeAll(async () => {
    pool = createUtcPool({ ...resolveTestPoolTarget(), max: 2 });
    db = drizzle(pool, { schema });
    await db.execute(sql`DELETE FROM ipos WHERE company_name LIKE 'Qznotice%'`);
    const built = {
      NSE: (await import('../../src/scrapers/nse-scraper-orchestrator-v2')).NSEScraperOrchestratorV2,
      CHITTORGARH: (await import('../../src/scrapers/chittorgarh-orchestrator-v2')).ChittorgarhScraperOrchestratorV2,
    };
    for (const [source, Orchestrator] of Object.entries(built)) {
      const o = new (Orchestrator as any)();
      o.initializeServices();
      orchestrators[source] = o;
    }
  });
  afterAll(async () => {
    if (db) await db.execute(sql`DELETE FROM ipos WHERE company_name LIKE 'Qznotice%'`);
    await pool?.end();
  });

  it.each([['allotmentDate', 'Alpha'], ['listingDate', 'Bravo']] as const)('%s: one row while they differ, none once they agree', async (field, word) => {
    const name = `Qznotice ${word} Limited`;
    const rows = async () => (await db.execute(sql`SELECT c.resolved_at FROM data_conflicts c JOIN ipos i ON i.id = c.ipo_id WHERE i.company_name = ${name} AND c.field_name = ${field}`)).rows as Array<{ resolved_at: string | null }>;
    await read('NSE', name, BASE);
    for (let cycle = 0; cycle < 2; cycle++) {
      await read('CHITTORGARH', name, { ...BASE, [field]: OTHER[field] });
      await read('NSE', name, BASE);
    }
    expect((await rows()).map((r) => r.resolved_at === null)).toEqual([true]);
    await read('CHITTORGARH', name, BASE);
    expect((await rows()).filter((r) => r.resolved_at === null)).toEqual([]);
  });

  it.each([['allotmentDate', 'Charlie'], ['listingDate', 'Delta']] as const)('%s: a source that moves its own date and moves it back leaves no open row', async (field, word) => {
    const name = `Qznotice ${word} Limited`;
    const open = async () => (await db.execute(sql`SELECT c.source1, c.source2, c.resolved_source FROM data_conflicts c JOIN ipos i ON i.id = c.ipo_id WHERE i.company_name = ${name} AND c.field_name = ${field} AND c.resolved_at IS NULL`)).rows;
    await read('CHITTORGARH', name, BASE);
    await read('NSE', name, BASE);
    await read('CHITTORGARH', name, { ...BASE, [field]: OTHER[field] });
    await read('CHITTORGARH', name, BASE);
    await read('NSE', name, BASE);
    expect(await open()).toEqual([]);
  });
});
