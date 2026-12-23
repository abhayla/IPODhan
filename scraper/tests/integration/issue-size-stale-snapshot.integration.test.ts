import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { Pool } from 'pg';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@ipodhan/shared/repositories';

/**
 * E-exchange-size-stale-blank: the scraper resolves a row from a cache up to 900 s old. An exchange
 * update made from such a copy must not blank, or put back, a value another source has stored since.
 */
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, eval: async () => 1, keys: async () => [], scan: async () => ['0', []] };
vi.mock('@ipodhan/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ipodhan/shared')>()),
  getRedisClient: () => noRedis,
}));

const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-00000057a1e5';
const NAME = 'Zzqstale Snapshot Testco Limited';
const SLUG = 'zzqstale-snapshot-testco-limited';
const FIVE_HUNDRED_CR = 5_000_000_000;

let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let savedFlags: Record<string, unknown> = {};

async function cleanup() {
  await db.delete(schema.fieldSources).where(eq(schema.fieldSources.ipoId, IPO));
  await db.delete(schema.dataConflicts).where(eq(schema.dataConflicts.ipoId, IPO));
  await db.delete(schema.auditLogs).where(eq(schema.auditLogs.ipoId, IPO));
  await db.delete(schema.ipos).where(eq(schema.ipos.id, IPO));
}

describe.skipIf(!DATABASE_URL)('an exchange update from a stale row copy keeps the stored values (ipodhan_test)', () => {
  beforeAll(async () => {
    pool = createUtcPool({ connectionString: DATABASE_URL });
    db = drizzle(pool, { schema });
    const { FEATURE_FLAGS } = await import('../../src/config/feature-flags');
    const flags = FEATURE_FLAGS as Record<string, unknown>;
    savedFlags = { ENABLE_DATA_CONSOLIDATION: flags.ENABLE_DATA_CONSOLIDATION, CONSOLIDATION_PERCENTAGE: flags.CONSOLIDATION_PERCENTAGE };
    flags.ENABLE_DATA_CONSOLIDATION = true;
    flags.CONSOLIDATION_PERCENTAGE = 100;
  });
  afterAll(async () => {
    const { FEATURE_FLAGS } = await import('../../src/config/feature-flags');
    Object.assign(FEATURE_FLAGS as Record<string, unknown>, savedFlags);
    if (db) await cleanup();
    await pool?.end();
  });
  beforeEach(async () => {
    await cleanup();
    await db.insert(schema.ipos).values({
      id: IPO, companyName: NAME, slug: SLUG, segment: 'MAINBOARD', offeringType: 'IPO', status: 'UPCOMING', sector: 'Technology',
    } as never);
  });

  const repo = () => new IPORepository(db as never, noRedis as never);
  const base = { companyName: NAME, segment: 'MAINBOARD', offeringType: 'IPO', status: 'UPCOMING' };
  const row = async () => (await db.select().from(schema.ipos).where(eq(schema.ipos.id, IPO)))[0];

  /** The row copy is taken BEFORE Chittorgarh writes, as a cached copy would be. */
  async function chittorgarhWritesAfterTheCopy() {
    const { upsertIPO } = await import('../../src/services/data-persister');
    const copy = await repo().findByIdUncached(IPO);
    await upsertIPO(repo(), { ...base, issueSize: FIVE_HUNDRED_CR, lotSize: 100 } as never, 'CHITTORGARH', copy as never);
    expect(Number((await row()).issueSize)).toBe(FIVE_HUNDRED_CR);
    return copy;
  }

  for (const source of ['NSE', 'BSE'] as const) {
    for (const [label, size] of [['with a size', 4_000_000_000], ['without a size', undefined]] as const) {
      it(`persister: ${source} ${label} from the old copy leaves 500 Cr`, async () => {
        const copy = await chittorgarhWritesAfterTheCopy();
        const { upsertIPO } = await import('../../src/services/data-persister');
        await upsertIPO(repo(), { ...base, issueSize: size, faceValue: 10 } as never, source, copy as never);
        expect(Number((await row()).issueSize)).toBe(FIVE_HUNDRED_CR);
        expect((await row()).lotSize).toBe(100);
      });

      it(`orchestrator: ${source} ${label} from the old copy leaves 500 Cr`, async () => {
        const copy = await chittorgarhWritesAfterTheCopy();
        const { createConsolidationOrchestrator, buildConsolidationDeps } = await import('../../src/services/consolidation-factory');
        const orchestrator = createConsolidationOrchestrator(repo(), buildConsolidationDeps(db, noRedis), noRedis as never);
        await orchestrator.consolidatedUpsertIPO({ ...base, issueSize: size, faceValue: 10 } as never, source, 1, copy as never);
        expect(Number((await row()).issueSize)).toBe(FIVE_HUNDRED_CR);
        expect((await row()).lotSize).toBe(100);
      });
    }
  }
});
