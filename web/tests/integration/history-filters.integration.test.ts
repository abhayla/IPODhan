/**
 * /history: search, gain/loss filter, sort and page number work together (real Postgres).
 *
 *   DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/history-filters.integration.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
// @ts-expect-error plain .mjs helper without types
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';
import { drizzle } from 'drizzle-orm/node-postgres';
import { like } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@/lib/repositories/ipo-repository';

const DATABASE_URL = process.env.DATABASE_URL;
const PREFIX = 'History Filter Fixture';
const SECTOR = 'History Filter Probe';
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] } as never;

describe.skipIf(!DATABASE_URL)('findHistorical: filters apply before pages are cut', () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let repo: IPORepository;
  const clean = () => db.delete(schema.ipos).where(like(schema.ipos.companyName, `${PREFIX}%`));

  beforeAll(async () => {
    pool = createUtcPool({ connectionString: DATABASE_URL });
    db = drizzle(pool, { schema });
    repo = new IPORepository(db as never, noRedis);
    await clean();
    // Newest first: gains and losses alternate, so a filter applied after the cut leaves short pages.
    const rows: Array<[string, string | null]> = [
      ['Alpha Gain', '10'], ['Alpha Loss', '-5'], ['Beta Gain', '30'], ['Beta NoPrice', null],
      ['Alpha Gain Two', '20'], ['Beta Loss', '-15'], ['Alpha Gain Three', '5'],
    ];
    for (const [i, [name, gain]] of rows.entries()) {
      const [row] = await db.insert(schema.ipos).values({
        companyName: `${PREFIX} ${name}`, slug: `history-filter-fixture-${i}`, status: 'LISTED', segment: 'MAINBOARD',
        offeringType: 'IPO', listingDate: `2025-03-${20 - i}`, sector: SECTOR,
      } as never).returning({ id: schema.ipos.id });
      await db.insert(schema.listingPerformance).values({
        ipoId: row.id, listingPrice: gain === null ? null : 100 + Number(gain), listingOpenPrice: gain === null ? null : 100 + Number(gain), issuePrice: 100,
        listingGainPercent: gain, dataSource: 'SCRAPER',
      } as never);
    }
  });
  afterAll(async () => {
    await clean();
    await pool.end();
  });

  it('a stored gain with no exchange opening price is not shown, so it is in neither filter and sorts last', async () => {
    const [row] = await db.insert(schema.ipos).values({
      companyName: `${PREFIX} Gamma Unproven`, slug: 'history-filter-fixture-unproven', status: 'LISTED', segment: 'MAINBOARD',
      offeringType: 'IPO', listingDate: '2025-03-01', sector: SECTOR,
    } as never).returning({ id: schema.ipos.id });
    await db.insert(schema.listingPerformance).values({
      ipoId: row.id, listingPrice: 150, issuePrice: 100, listingGainPercent: '50', dataSource: 'SCRAPER',
    } as never);
    try {
      for (const performance of ['Positive', 'Negative'] as const) {
        expect(names(await repo.findHistorical({ sector: SECTOR, performance }))).not.toContain('Gamma Unproven');
      }
      const sorted = names(await repo.findHistorical({ sector: SECTOR, sort: 'listing_gain', sortOrder: 'desc' }));
      expect(sorted[0]).toBe('Beta Gain');
      expect(sorted.slice(-2).sort()).toEqual(['Beta NoPrice', 'Gamma Unproven']);
    } finally {
      await db.delete(schema.ipos).where(like(schema.ipos.companyName, `${PREFIX} Gamma%`));
    }
  });

  const names = (res: Awaited<ReturnType<IPORepository['findHistorical']>>) =>
    res.data.map((i) => i.companyName.replace(`${PREFIX} `, ''));

  it('gain filter: full pages, total and page count of the filtered list, no-price IPOs left out', async () => {
    const q = { sector: SECTOR, performance: 'Positive' as const, limit: 2 };
    const p1 = await repo.findHistorical({ ...q, page: 1 });
    const p2 = await repo.findHistorical({ ...q, page: 2 });
    expect(names(p1)).toEqual(['Alpha Gain', 'Beta Gain']);
    expect(names(p2)).toEqual(['Alpha Gain Two', 'Alpha Gain Three']);
    expect(p1.meta).toMatchObject({ total: 4, totalPages: 2, hasNext: true });
    expect(p2.meta.hasNext).toBe(false);
  });

  it('loss filter: total counts losses only', async () => {
    const res = await repo.findHistorical({ sector: SECTOR, performance: 'Negative', limit: 2 });
    expect([names(res), res.meta.total]).toEqual([['Alpha Loss', 'Beta Loss'], 2]);
  });

  it('search, filter, sort and page together', async () => {
    const q = { sector: SECTOR, search: 'alpha', performance: 'Positive' as const, sort: 'listing_gain' as const, sortOrder: 'desc' as const, limit: 2 };
    const p2 = await repo.findHistorical({ ...q, page: 2 });
    expect(names(await repo.findHistorical({ ...q, page: 1 }))).toEqual(['Alpha Gain Two', 'Alpha Gain']);
    expect([names(p2), p2.meta.total]).toEqual([['Alpha Gain Three'], 3]);
  });

  it.each(['desc', 'asc'] as const)('listing gain sort %s puts IPOs with no gain last', async (sortOrder) => {
    const res = await repo.findHistorical({ sector: SECTOR, sort: 'listing_gain', sortOrder, limit: 20 });
    expect(names(res).at(-1)).toBe('Beta NoPrice');
    expect(names(res)[0]).toBe(sortOrder === 'desc' ? 'Beta Gain' : 'Beta Loss');
  });
});
