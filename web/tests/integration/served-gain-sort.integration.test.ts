import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, like, sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { configureUtcTimestampParsing } from '@ipodhan/shared/db';
import { servedGainSql } from '@/lib/repositories/served-gain-sql';
import { IPORepository } from '@/lib/repositories/ipo-repository';

/** W1: the current-gain sort orders by the gain a reader is served; stale or unstamped gains are blank and last. */
const PREFIX = 'W1 Gain Sort Fixture';
const NOW = new Date('2026-12-18T09:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] } as never;
let pool: Pool;
let db: ReturnType<typeof drizzle>;

async function seed(name: string, gain: number, nseAsOf: Date | null, listingDate = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10)) {
  const [row] = await db.insert(schema.ipos).values({
    companyName: `${PREFIX} ${name}`, slug: `w1-gain-sort-${name.toLowerCase()}`, status: 'LISTED', segment: 'MAINBOARD', offeringType: 'IPO', listingDate,
  } as never).returning({ id: schema.ipos.id });
  await db.insert(schema.listingPerformance).values({
    ipoId: row.id, listingPrice: 120, issuePrice: 100, dataSource: 'SCRAPER',
    currentPriceNse: 100 + gain, currentPriceNseAsOf: nseAsOf, currentGainPercent: String(gain),
  } as never);
}
async function cleanup() {
  await db.delete(schema.ipos).where(like(schema.ipos.companyName, `${PREFIX}%`));
}

beforeAll(async () => {
  configureUtcTimestampParsing();
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, options: '-c timezone=UTC' });
  db = drizzle(pool, { schema });
  await cleanup();
  const real = (h: number) => new Date(Date.now() - h * 3_600_000);
  await seed('Fresh10', 10, real(1));
  await seed('Fresh30', 30, real(2));
  await seed('StaleHuge', 90, real(24 * 9));
  await seed('NoAsOf', 80, null);
  // Requirement 10.7: past the 90-day window a reader is served no current gain, however fresh the read.
  await seed('PastWindow', 70, real(1), new Date(Date.now() - 100 * 86_400_000).toISOString().slice(0, 10));
});
afterAll(async () => { await cleanup(); await pool.end(); });

describe('servedGainSql ordering', () => {
  for (const dir of ['DESC', 'ASC'] as const) {
    it(`${dir}: served gains in order, blanks last`, async () => {
      const rows = await db
        .select({ name: schema.ipos.companyName })
        .from(schema.ipos)
        .leftJoin(schema.listingPerformance, eq(schema.ipos.id, schema.listingPerformance.ipoId))
        .where(like(schema.ipos.companyName, `${PREFIX}%`))
        .orderBy(sql`${servedGainSql(new Date())} ${sql.raw(dir)} NULLS LAST`);
      const names = rows.map((r) => r.name.replace(`${PREFIX} `, ''));
      expect(names.slice(0, 2)).toEqual(dir === 'DESC' ? ['Fresh30', 'Fresh10'] : ['Fresh10', 'Fresh30']);
      expect(names.slice(2).sort()).toEqual(['NoAsOf', 'PastWindow', 'StaleHuge']);
    });
  }
});

describe('IPORepository.findListings currentGain sort (W1)', () => {
  for (const dir of ['desc', 'asc'] as const) {
    it(`${dir}: orders by the served gain, blanks last`, async () => {
      const repo = new IPORepository(db as never, noRedis);
      const res = await repo.findListings({ sortBy: 'currentGain', sortOrder: dir, limit: 1000, page: 1 });
      const names = res.data.filter((r) => r.companyName.startsWith(PREFIX)).map((r) => r.companyName.replace(`${PREFIX} `, ''));
      expect(names.slice(0, 2)).toEqual(dir === 'desc' ? ['Fresh30', 'Fresh10'] : ['Fresh10', 'Fresh30']);
      expect(names.slice(2).sort()).toEqual(['NoAsOf', 'PastWindow', 'StaleHuge']);
    });
  }
});
