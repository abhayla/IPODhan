/**
 * OD-234: a LISTED row that NSE and BSE both answered "not listed" stays out of the Listed filter,
 * its rows AND its counts. Real Postgres (the witness test is jsonb SQL).
 *
 *   DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/listing-not-confirmed-counts.integration.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
// @ts-expect-error plain .mjs helper without types
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';
import { drizzle } from 'drizzle-orm/node-postgres';
import { inArray } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@/lib/repositories/ipo-repository';

const DATABASE_URL = process.env.DATABASE_URL;
const GHOST = '00000000-0000-4000-9234-000000000001';
const REAL = '00000000-0000-4000-9234-000000000002';
const SECTOR = 'OD234 Probe Sector';
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] } as never;

describe.skipIf(!DATABASE_URL)('OD-234: Listed filter rows and counts', () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let repo: IPORepository;
  const clean = async () => {
    await db.delete(schema.fieldSources).where(inArray(schema.fieldSources.ipoId, [GHOST, REAL]));
    await db.delete(schema.ipos).where(inArray(schema.ipos.id, [GHOST, REAL]));
  };

  beforeAll(async () => {
    pool = createUtcPool({ connectionString: DATABASE_URL });
    db = drizzle(pool, { schema });
    repo = new IPORepository(db as never, noRedis);
    await clean();
    const row = { segment: 'SME' as const, offeringType: 'IPO' as const, status: 'LISTED' as const, openDate: '2025-06-26', closeDate: '2025-07-03', listingDate: '2025-07-06', sector: SECTOR };
    await db.insert(schema.ipos).values([
      { ...row, id: GHOST, companyName: 'OD234 Ghost Papers', slug: 'od234-ghost-papers' },
      { ...row, id: REAL, companyName: 'OD234 Real Papers', slug: 'od234-real-papers' },
    ]);
    const at = new Date().toISOString();
    await db.insert(schema.fieldSources).values([
      { ipoId: GHOST, tableName: 'ipos', fieldName: 'listingDate', rowKey: '', source: 'CHITTORGARH', witnesses: ['NSE', 'BSE'].map((source) => ({ source, value: null, outcome: 'NOT_LISTED', at })) },
      { ipoId: REAL, tableName: 'ipos', fieldName: 'listingDate', rowKey: '', source: 'NSE' },
    ]);
  });
  afterAll(async () => {
    await clean();
    await pool.end();
  });

  it('findAll with status LISTED: row and total leave it out; without a status filter it stays', async () => {
    const listed = await repo.findAll({ status: ['LISTED'], sector: SECTOR });
    expect([listed.data.map((i) => i.id), listed.meta.total]).toEqual([[REAL], 1]);
    expect((await repo.findAll({ sector: SECTOR })).meta.total).toBe(2);
  });

  it('findHistorical: row and total', async () => {
    const res = await repo.findHistorical({ sector: SECTOR });
    expect([res.data.map((i) => i.id), res.meta.total]).toEqual([[REAL], 1]);
  });

  it('findListings: row and total', async () => {
    const res = await repo.findListings({ category: 'SME', year: '2025' });
    expect([res.data.map((i) => i.companyName).filter((n) => n.startsWith('OD234')), res.pagination.total]).toEqual([['OD234 Real Papers'], 1]);
  });
});
