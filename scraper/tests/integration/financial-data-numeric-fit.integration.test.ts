// A figure too large for its numeric column must not lose the whole financial_data row.
// Oswal Cables DRHP p285: the share count 18,90,00,000 was read as EPS, numeric(10,2) overflowed,
// and the save failed with "Failed to upsert financial data" (A-DOC-rhp). Real Postgres.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import * as schema from '../../../packages/shared/src/db/schema';
import { FinancialDataRepository } from '../../../packages/shared/src/repositories/financial-data-repository';
import { getTestDb, cleanupTestDb } from '../test-utils/db';

const IPO_ID = '00000000-0000-4000-8000-00000000d0c1';

describe.skipIf(!process.env.DATABASE_URL)('financial_data save with a figure that does not fit its column', () => {
  let db: Awaited<ReturnType<typeof getTestDb>>;
  let redis: Redis;

  const wipe = async () => {
    await db.delete(schema.financialData).where(eq(schema.financialData.ipoId, IPO_ID));
    await db.delete(schema.ipos).where(eq(schema.ipos.id, IPO_ID));
  };

  beforeAll(async () => {
    db = await getTestDb();
    redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379/15');
    await wipe();
    await db.insert(schema.ipos).values({
      id: IPO_ID,
      companyName: 'Oswal Cables Limited',
      slug: 'numeric-fit-oswal-cables',
      status: 'UPCOMING',
      segment: 'MAINBOARD',
    } as never);
  }, 60000);

  afterAll(async () => {
    await wipe();
    await redis.quit();
    await cleanupTestDb();
  });

  it('stores every figure that fits and leaves the one that does not blank', async () => {
    const repo = new FinancialDataRepository(db as never, redis as never);
    await repo.upsert({ ipoId: IPO_ID, netWorth: '123.45', eps: '189000000.00', ronw: '18.20' });
    const [row] = await db.select().from(schema.financialData).where(eq(schema.financialData.ipoId, IPO_ID));
    expect(row.netWorth).toBe('123.45');
    expect(row.ronw).toBe('18.20');
    expect(row.eps).toBeNull();
  });
});
