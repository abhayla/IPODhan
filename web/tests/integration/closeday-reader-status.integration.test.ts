/**
 * Requirement 9.3 (OD-220, E-check-closeday-open-after-cutoff): every reader read of an IPO says CLOSED from the
 * bidding cut-off of its close day, while the stored status stays OPEN. Real repository, real SQL, ipodhan_test.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, inArray } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@/lib/repositories/ipo-repository';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const DATABASE_URL = process.env.DATABASE_URL;
const SECTOR = 'Closeday Probe Sector';
const rows = [
  { id: '00000000-0000-4000-9093-000000000001', slug: 'closeday-probe-today', name: 'Closeday Probe Today Ltd', close: '2026-12-15' },
  { id: '00000000-0000-4000-9093-000000000002', slug: 'closeday-probe-later', name: 'Closeday Probe Later Ltd', close: '2026-12-17' },
];
const [TODAY, LATER] = rows.map((r) => r.slug);

// Caches nothing, so every read is the database read.
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0 } as never;

describe.skipIf(!DATABASE_URL)('requirement 9.3: reader status on the close day', () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let repo: IPORepository;

  const cleanup = () => db.delete(schema.ipos).where(inArray(schema.ipos.id, rows.map((r) => r.id)));
  const list = async (status: 'OPEN' | 'CLOSED') =>
    (await repo.findAll({ status: [status], sector: SECTOR, limit: 10, sortBy: 'closeDate', sortOrder: 'asc' })).data.map((r) => [r.slug, r.status]);

  beforeAll(async () => {
    pool = createUtcPool({ connectionString: DATABASE_URL, max: 2 });
    const current = await pool.query('select current_database() as d');
    if (current.rows[0].d !== 'ipodhan_test') throw new Error(`Refusing to run against ${current.rows[0].d}`);
    db = drizzle(pool, { schema });
    repo = new IPORepository(db as never, noRedis);
    await cleanup();
    for (const r of rows) {
      await db.insert(schema.ipos).values({
        id: r.id, companyName: r.name, slug: r.slug, sector: SECTOR, status: 'OPEN', offeringType: 'IPO',
        segment: 'MAINBOARD', openDate: '2026-12-13', closeDate: r.close,
      });
    }
  });

  afterAll(async () => {
    vi.useRealTimers();
    if (db) await cleanup();
    await pool?.end();
  });

  const at = (iso: string) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(iso));
  };

  it('16:59 IST: open everywhere', async () => {
    at('2026-12-15T11:29:00Z');
    expect(await list('OPEN')).toEqual([[TODAY, 'OPEN'], [LATER, 'OPEN']]);
    expect(await list('CLOSED')).toEqual([]);
    expect((await repo.findBySlug(TODAY))?.status).toBe('OPEN');
    expect((await repo.findBySlugWithFallback(TODAY))?.status).toBe('OPEN');
  });

  it.each(['2026-12-15T11:30:00Z', '2026-12-15T11:31:00Z', '2026-12-16T03:00:00Z'])(
    'at %s: the ended IPO reads CLOSED in lists, filters and by address; the later one stays open',
    async (iso) => {
      at(iso);
      expect(await list('OPEN')).toEqual([[LATER, 'OPEN']]);
      expect(await list('CLOSED')).toEqual([[TODAY, 'CLOSED']]);
      expect((await repo.findBySlug(TODAY))?.status).toBe('CLOSED');
      expect((await repo.findById(rows[0].id))?.status).toBe('CLOSED');
      // The page and /api/ipos/[slug] read through the fallback lookup; the calendar through findAllWithDetails.
      expect((await repo.findBySlugWithFallback(TODAY))?.status).toBe('CLOSED');
      expect((await repo.findAllWithDetails({ category: ['MAINBOARD'] })).find((r) => r.slug === TODAY)?.status).toBe('CLOSED');
      expect((await repo.search('Closeday Probe Today'))[0]?.status).toBe('CLOSED');
    },
  );

  it('search suggestions for an unknown address read CLOSED after the cut-off', async () => {
    at('2026-12-15T11:31:00Z');
    const hit = (await repo.searchByName('Closeday Probe Today', { limit: 5 })).find((r) => r.ipo.slug === TODAY);
    expect(hit?.ipo.status).toBe('CLOSED');
  });

  it('an admin read and the stored row stay OPEN', async () => {
    at('2026-12-15T11:31:00Z');
    const admin = await repo.findAll({ status: ['OPEN'], sector: SECTOR, limit: 10, sortBy: 'closeDate', sortOrder: 'asc', includeHidden: true });
    expect(admin.data.map((r) => [r.slug, r.status])).toEqual([[TODAY, 'OPEN'], [LATER, 'OPEN']]);
    expect(admin.meta.total).toBe(2);
    expect((await repo.findBySlug(TODAY, { includeHidden: true }))?.status).toBe('OPEN');
    expect((await repo.findById(rows[0].id, { includeHidden: true }))?.status).toBe('OPEN');
    const [stored] = await db.select({ s: schema.ipos.status }).from(schema.ipos).where(eq(schema.ipos.id, rows[0].id));
    expect(stored.s).toBe('OPEN');
  });
});
