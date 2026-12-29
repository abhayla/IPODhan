import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, inArray } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import {
  IPORepository,
  FieldSourcesRepository,
  resolveIpoRow,
  inferBoundVia,
  withSourceKeyLineage,
  createFieldProtectionService,
  SOURCE_KEY_NO_WRITE_ERROR_NAMES,
} from '@ipodhan/shared';
import { DataConflictsRepository } from '@ipodhan/shared/repositories';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import { createOpeningDayWriter, createProvenanceRecorder } from '../../src/scheduler/opening-day-discovery';
import { asArray, type BSEDetailRow } from '../../src/scrapers/bse-api-scraper';
import { checkExchangePullNotices, type PullNoticeCandidate } from '../../src/services/exchange-pull-notice';
import { DataConsolidationService } from '../../src/services/data-consolidation-service';
import { normalizeCompanyNameForMatching, computeIpoIdentitySlug } from '../../src/services/data-persister';

/**
 * W1-09 (requirement 1.9) on Postgres: BSE's recorded answers change a stored OPEN IPO to POSTPONED / WITHDRAWN
 * through the real OD-87 writer and consolidation, and an admin-held status is kept.
 */
const DATABASE_URL = process.env.DATABASE_URL;

const CASES = [
  { ipoNo: 7794, name: 'Dhanwel Hybrid Seeds Limited', symbol: 'DHANWEL', status: 'POSTPONED' },
  { ipoNo: 7698, name: 'Leapfrog Engineering Services Limited', symbol: 'LESL', status: 'POSTPONED' },
  { ipoNo: 7799, name: 'Twinkle Papers Limited', symbol: 'TWINKLE', status: 'WITHDRAWN' },
] as const;

const recorded = (n: number): BSEDetailRow =>
  asArray<BSEDetailRow>(
    JSON.parse(readFileSync(new URL(`../fixtures/bse/bse-detail-${n}-recorded-2026-12-29.json`, import.meta.url), 'utf8')),
  )[0];

let pool: Pool | null = null;
let db: ReturnType<typeof drizzle> | null = null;

const noRedis = {
  get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0,
  keys: async () => [], scan: async () => ['0', []],
} as never;

function realWriter() {
  const repo = new IPORepository(db as never, noRedis);
  const fieldSources = new FieldSourcesRepository(db as never, noRedis);
  const recorder = createProvenanceRecorder(fieldSources);
  const decision = new DataConsolidationService(
    recorder.repo,
    new DataConflictsRepository(db as never, noRedis),
    new ListingPerformanceRepository(db as never, noRedis)
  );
  return createOpeningDayWriter({
    ipoRepository: repo as any,
    resolveIpoRow: resolveIpoRow as any,
    inferBoundVia: inferBoundVia as any,
    withSourceKeyLineage,
    noWriteErrorNames: SOURCE_KEY_NO_WRITE_ERROR_NAMES,
    fieldProtection: createFieldProtectionService(db as never, null) as any,
    consolidateFields: (input) => decision.consolidateIPOData(input as any) as any,
    fieldSources: fieldSources as any,
    sourceTrackingEnabled: true,
    decisionProvenance: recorder,
    normalizeName: normalizeCompanyNameForMatching,
    identitySlug: computeIpoIdentitySlug as any,
  });
}

async function cleanup() {
  const rows = await db!.select({ id: schema.ipos.id }).from(schema.ipos).where(inArray(schema.ipos.companyName, CASES.map((c) => c.name)));
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return;
  for (const t of [schema.ipoSourceKeys, schema.fieldSources, schema.dataConflicts, schema.fieldProtectionMetadata]) {
    await db!.delete(t).where(inArray(t.ipoId, ids));
  }
  await db!.delete(schema.ipos).where(inArray(schema.ipos.id, ids));
}

async function seedOpen(c: (typeof CASES)[number]): Promise<PullNoticeCandidate> {
  const [row] = await db!.insert(schema.ipos).values({
    companyName: c.name, slug: computeIpoIdentitySlug({ companyName: c.name } as never), symbol: c.symbol,
    status: 'OPEN', offeringType: 'IPO', segment: 'SME', openDate: '2026-06-23', closeDate: '2026-06-25', bseIpoNo: c.ipoNo,
  } as never).returning();
  await db!.insert(schema.ipoSourceKeys).values({
    ipoId: row.id, source: 'BSE', keyType: 'BSE_IPO_NO', keyValue: String(c.ipoNo), state: 'ACTIVE',
    bindingValue: String(c.ipoNo), boundVia: 'CREATE', boundBy: 'test',
  } as never);
  return { id: row.id, companyName: c.name, symbol: c.symbol, segment: 'SME', openDate: '2026-06-23', closeDate: '2026-06-25', bseIpoNo: c.ipoNo };
}

const run = (candidate: PullNoticeCandidate) =>
  checkExchangePullNotices([candidate], {
    readBseDetail: async (n) => recorded(n),
    writeRow: realWriter(),
    bseBoardIpoNos: new Set(),
    nseList: [],
  });

const stored = async (id: string) => (await db!.select().from(schema.ipos).where(eq(schema.ipos.id, id)))[0];

beforeAll(async () => {
  if (!DATABASE_URL) return;
  pool = new Pool({ connectionString: DATABASE_URL, max: 4, options: '-c timezone=UTC' });
  db = drizzle(pool, { schema });
});
beforeEach(async () => { if (db) await cleanup(); });
afterAll(async () => { if (db) await cleanup(); await pool?.end(); });

describe.skipIf(!DATABASE_URL)('exchange pull notice writes through the real write path (W1-09)', () => {
  it.each(CASES)('$ipoNo: a stored OPEN IPO becomes $status, dates unchanged, BSE recorded as the source', async (c) => {
    const candidate = await seedOpen(c);
    const out = await run(candidate);
    expect(out.failures).toEqual([]);
    expect(out.written).toEqual([{ companyName: c.name, source: 'BSE', status: c.status, outcome: 'updated' }]);
    const row = await stored(candidate.id);
    expect(row.status).toBe(c.status);
    expect([row.openDate, row.closeDate, row.companyName]).toEqual(['2026-06-23', '2026-06-25', c.name]);
    const prov = await db!.select().from(schema.fieldSources).where(eq(schema.fieldSources.ipoId, candidate.id));
    expect(prov.filter((p) => p.fieldName === 'status').map((p) => p.source)).toEqual(['BSE']);
  });

  it('an admin-held status is kept', async () => {
    const candidate = await seedOpen(CASES[0]);
    await db!.insert(schema.fieldProtectionMetadata).values({
      ipoId: candidate.id, tableName: 'ipos', fieldName: 'status', isProtected: true, manuallyEditedBy: 'admin',
    } as never);
    await run(candidate);
    expect((await stored(candidate.id)).status).toBe('OPEN');
  });
});
