/** Requirement 4.3 on a real Postgres: a late timetable date reaches the paged admin queue, on its own table. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { db } from '@/lib/db';
import { getRedisClient } from '@/lib/cache/redis-client';
import { AdminQueueService } from '@/lib/services/admin-queue-service';
import { adminQueueCacheKeys } from '@/lib/cache/cache-keys';

const id = randomUUID();
const slug = `qtt-${Date.now().toString(36)}`;
const ago = (days: number) => new Date(Date.now() + 330 * 60_000 - days * 86_400_000).toISOString().slice(0, 10);
const service = () => new AdminQueueService(db as never, getRedisClient());
const dropCache = () => getRedisClient().del(...adminQueueCacheKeys()).catch(() => 0);
const mine = async () => (await service().getQueue({ page: 1, pageSize: 50, ipo: slug })).entries
  .map((e) => (e.type === 'item' ? `${e.item.kind}:${e.item.tableName}.${e.item.fieldName}` : 'ipo'))
  .sort();

describe('admin queue: SEBI timetable flags', () => {
  beforeAll(async () => {
    const holidayYears = [ago(6).slice(0, 4), ago(-10).slice(0, 4)];
    for (const year of new Set(holidayYears)) {
      await db.execute(sql`INSERT INTO market_holidays (date, description, exchange, type, year) VALUES (${`${year}-01-26`}, 'Republic Day', 'BOTH', 'TRADING', ${Number(year)}) ON CONFLICT DO NOTHING`);
    }
    await db.execute(sql`INSERT INTO ipos (id, slug, company_name, segment, status, offering_type, open_date, close_date, allotment_date)
      VALUES (${id}, ${slug}, ${`${slug} Ltd`}, 'MAINBOARD', 'CLOSED', 'IPO', ${ago(8)}, ${ago(6)}, ${ago(1)})`);
    await db.execute(sql`INSERT INTO ipo_details (ipo_id, credit_of_shares_date, data_source) VALUES (${id}, ${ago(0)}, 'test')`);
    await dropCache();
  });
  afterAll(async () => {
    await db.execute(sql`DELETE FROM ipo_details WHERE ipo_id = ${id}`);
    await db.execute(sql`DELETE FROM ipos WHERE id = ${id}`);
    await dropCache();
  });

  it('lists each late date once, and drops it when the stored date is put right', async () => {
    expect(await mine()).toEqual(['flagged:ipo_details.creditOfSharesDate', 'flagged:ipos.allotmentDate']);
    await db.execute(sql`UPDATE ipos SET allotment_date = NULL WHERE id = ${id}`);
    await db.execute(sql`UPDATE ipo_details SET credit_of_shares_date = NULL WHERE ipo_id = ${id}`);
    await dropCache();
    expect(await mine()).toEqual([]);
  });
});
