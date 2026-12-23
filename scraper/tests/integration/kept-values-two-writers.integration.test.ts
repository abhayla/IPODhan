import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { Pool } from 'pg';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@ipodhan/shared/repositories';

/**
 * E-kept-fields-write-back: writer A reads the row, writer B stores a newer value, writer A writes.
 * A must name only what it changes, and must write nothing when it cannot re-read the row.
 */
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, eval: async () => 1, keys: async () => [], scan: async () => ['0', []] };
vi.mock('@ipodhan/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ipodhan/shared')>()),
  getRedisClient: () => noRedis,
}));

const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-0000000c0de5';
const NAME = 'Zzqkept Values Testco Limited';
const SLUG = 'zzqkept-values-testco-limited';

let pool: Pool;
let otherPool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let otherDb: ReturnType<typeof drizzle<typeof schema>>;
let savedFlags: Record<string, unknown> = {};

async function cleanup() {
  await db.delete(schema.fieldSources).where(eq(schema.fieldSources.ipoId, IPO));
  await db.delete(schema.dataConflicts).where(eq(schema.dataConflicts.ipoId, IPO));
  await db.delete(schema.auditLogs).where(eq(schema.auditLogs.ipoId, IPO));
  await db.delete(schema.ipos).where(eq(schema.ipos.id, IPO));
}

describe.skipIf(!DATABASE_URL)('a writer never puts its own earlier copy back over another writer (ipodhan_test)', () => {
  beforeAll(async () => {
    pool = createUtcPool({ connectionString: DATABASE_URL });
    otherPool = createUtcPool({ connectionString: DATABASE_URL });
    db = drizzle(pool, { schema });
    otherDb = drizzle(otherPool, { schema });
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
    await otherPool?.end();
  });
  beforeEach(async () => {
    await cleanup();
    await db.insert(schema.ipos).values({
      id: IPO, companyName: NAME, slug: SLUG, segment: 'MAINBOARD', offeringType: 'IPO', status: 'UPCOMING', sector: 'Technology',
      lotSize: 100, faceValue: 10, symbol: 'ZZQKEPT', companyDescription: 'old text',
    } as never);
  });

  const base = { companyName: NAME, segment: 'MAINBOARD', offeringType: 'IPO', status: 'UPCOMING' };
  const row = async () => (await db.select().from(schema.ipos).where(eq(schema.ipos.id, IPO)))[0];
  /** Writer B's newer values, stored over its own connection. */
  const otherWriter = () =>
    otherDb.update(schema.ipos).set({ lotSize: 120, symbol: 'ZZQNEW', companyDescription: 'new text' }).where(eq(schema.ipos.id, IPO));

  /** Writer A's repository: writer B commits right after A's fresh read, or A's fresh read fails. */
  function repoFor(mode: 'other-writer' | 'read-fails') {
    const repo = new IPORepository(db as never, noRedis as never);
    const read = repo.findByIdUncached.bind(repo);
    let raced = false;
    repo.findByIdUncached = async (id: string) => {
      if (mode === 'read-fails') throw new Error('connection terminated');
      const copy = await read(id);
      if (!raced) {
        raced = true;
        await otherWriter();
      }
      return copy;
    };
    return repo;
  }
  const storedCopy = () => new IPORepository(db as never, noRedis as never).findByIdUncached(IPO);

  async function viaPersister(repo: IPORepository, incoming: Record<string, unknown>) {
    const copy = await storedCopy();
    const { upsertIPO } = await import('../../src/services/data-persister');
    return upsertIPO(repo, { ...base, ...incoming } as never, 'NSE', copy as never);
  }
  async function viaOrchestrator(repo: IPORepository, incoming: Record<string, unknown>) {
    const copy = await storedCopy();
    const { createConsolidationOrchestrator, buildConsolidationDeps } = await import('../../src/services/consolidation-factory');
    const orchestrator = createConsolidationOrchestrator(repo, buildConsolidationDeps(db, noRedis), noRedis as never);
    return orchestrator.consolidatedUpsertIPO({ ...base, ...incoming } as never, 'NSE', 1, copy as never);
  }

  for (const [door, write] of [['persister', viaPersister], ['orchestrator', viaOrchestrator]] as const) {
    for (const [label, incoming] of [
      ['sends none of them', {}],
      ['repeats the old ones', { lotSize: 100, symbol: 'ZZQKEPT', companyDescription: 'old text' }],
    ] as const) {
      it(`${door}: a writer that ${label} keeps the other writer's values and lands its own change`, async () => {
        await write(repoFor('other-writer'), { ...incoming, allotmentDate: '2026-12-30' });
        const stored = await row();
        expect(stored.lotSize).toBe(120);
        expect(stored.symbol).toBe('ZZQNEW');
        expect(stored.companyDescription).toBe('new text');
        expect(String(stored.allotmentDate)).toContain('2026-12-30');
      });
    }
  }

  it('persister: a failed re-read writes nothing and throws the named failure', async () => {
    await expect(viaPersister(repoFor('read-fails'), { allotmentDate: '2026-12-30' })).rejects.toThrow(/ROW_REREAD_FAILED.*connection terminated/);
    expect((await row()).allotmentDate).toBeNull();
  });

  it('orchestrator: a failed re-read writes nothing and reports the named failure', async () => {
    const result = await viaOrchestrator(repoFor('read-fails'), { allotmentDate: '2026-12-30' });
    expect(result.skipped).toBe(true);
    expect(result.skipReason).toMatch(/ROW_REREAD_FAILED.*connection terminated/);
    expect((await row()).allotmentDate).toBeNull();
  });
});
