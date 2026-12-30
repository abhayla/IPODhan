/**
 * E-kpi-persister-stamp-blanks: a filing whose figure is not the stored one must not remove the stored figure's
 * fiscal-year stamp, which is what lets a reader see it.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import * as schema from '../../../packages/shared/src/db/schema';
import { FinancialDataRepository } from '../../../packages/shared/src/repositories/financial-data-repository';
import { hideUnprovenPeriodFigures, type KpiPeriods } from '../../../packages/shared/src/utils/kpi-period';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { makeKpiPeriodFillDeps, runKpiPeriodFill } from '../../src/services/kpi-period-fill.js';
import { persistFilingExtraction, type FilingPersisterDeps } from '../../src/services/filing-persister.js';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

const IPO_ID = '7e1b0c52-0000-4000-8000-00000000b1a5';
const pool = createUtcPool({ ...resolveTestPoolTarget(), max: 2 });
const db = drizzle(pool, { schema });
const redis = new Redis(process.env.REDIS_URL!);
const repo = new FinancialDataRepository(db, redis);
const passed = (value: unknown) => ({ value, check: { passed: true } });

/** A draft read after the prospectus: it prints FY2025 figures and may not replace any stored one. */
async function readOlderDraft(ronw: number): Promise<void> {
  const extraction = {
    unit: 'CRORE',
    fields: { eps_basic_by_fy: passed({ 2025: 4.1 }), ronw_by_fy: passed({ 2025: ronw }) },
  } as never;
  const deps = {
    ipoRepository: { findById: vi.fn(async () => ({ id: IPO_ID, companyName: 'Stamp Fixture Ltd', status: 'OPEN', registrar: null })) },
    financialStatements: { upsert: vi.fn(), listByIpo: vi.fn(async () => []) },
    ipoValuation: { upsert: vi.fn() },
    promoters: { replacePromoters: vi.fn(), replaceAcquisitionRanges: vi.fn() },
    riskFactors: { replaceForIpo: vi.fn() },
    intermediaries: { replaceForIpo: vi.fn() },
    brlmTrackRecord: { upsert: vi.fn() },
    peerCompanies: { replaceForIpo: vi.fn() },
    financialData: repo,
    fieldSources: { findByField: vi.fn(async () => null), trackFieldUpdate: vi.fn() },
    ipoDetailsWriter: { upsert: vi.fn() },
    ocrPrecedence: { finalDocumentRead: vi.fn(async () => true) },
  } as unknown as FilingPersisterDeps;
  await persistFilingExtraction(IPO_ID, extraction, { docType: 'DRHP', apply: true }, deps);
}

async function seed(kpiPeriods: KpiPeriods): Promise<void> {
  await db.delete(schema.financialData).where(eq(schema.financialData.ipoId, IPO_ID));
  await db.insert(schema.financialData).values({ ipoId: IPO_ID, ronw: '20.50', eps: '9.00', kpiPeriods });
}

async function shown() {
  const [row] = await db.select().from(schema.financialData).where(eq(schema.financialData.ipoId, IPO_ID));
  return hideUnprovenPeriodFigures(row)!;
}

const PROVEN: KpiPeriods = { ronw: { fy: 2026, v: 20.5 }, eps: { fy: 2026, v: 9 } };

beforeAll(async () => {
  await db.delete(schema.ipos).where(eq(schema.ipos.id, IPO_ID));
  await db.insert(schema.ipos).values({ id: IPO_ID, companyName: 'Stamp Fixture Ltd', slug: 'stamp-fixture-ltd', status: 'OPEN' } as never);
});
afterAll(async () => {
  await db.delete(schema.ipos).where(eq(schema.ipos.id, IPO_ID));
  await redis.quit();
  await pool.end();
});

describe('financials persister period stamps', () => {
  beforeEach(() => seed(PROVEN));

  it('keeps a correct figure shown when a later-read draft prints a different one', async () => {
    await readOlderDraft(8);
    const row = await shown();
    expect(row).toMatchObject({ ronw: '20.50', eps: '9.00', periodYears: { ronw: 2026, eps: 2026 } });
  });

  it('keeps the newer year when an older document prints the same value', async () => {
    await readOlderDraft(20.5);
    expect((await shown()).periodYears).toMatchObject({ ronw: 2026 });
  });

  it('proves an unstamped stored figure the document prints, and leaves a different one blank', async () => {
    await seed({});
    await readOlderDraft(20.5);
    const row = await shown();
    expect(row).toMatchObject({ ronw: '20.50', eps: null, periodYears: { ronw: 2025 } });
  });
});

describe('year fill window (requirement 1.17)', () => {
  const listedId = '7e1b0c52-0000-4000-8000-00000000b1a6';
  const oldId = '7e1b0c52-0000-4000-8000-00000000b1a7';
  const rows = [
    { id: listedId, slug: 'just-listed-fixture', closedDaysAgo: 7 },
    { id: oldId, slug: 'old-listed-fixture', closedDaysAgo: 8 },
  ];
  const day = (ago: number) => istDayIso(new Date(Date.now() - ago * 86_400_000));

  afterAll(async () => {
    for (const r of rows) await db.delete(schema.ipos).where(eq(schema.ipos.id, r.id));
  });

  it('reads the IPO closed 7 days ago, not the one closed 8 days ago', async () => {
    for (const r of rows) {
      await db.delete(schema.ipos).where(eq(schema.ipos.id, r.id));
      await db.insert(schema.ipos).values({
        id: r.id, companyName: r.slug, slug: r.slug, status: 'LISTED', closeDate: day(r.closedDaysAgo),
        verifierUrl: `https://www.chittorgarh.com/ipo/${r.slug}/1/`,
      } as never);
      await db.insert(schema.financialData).values({ ipoId: r.id, roe: '10.00' });
    }
    const deps = makeKpiPeriodFillDeps({ db: db as never, redis, filterPatchUnderHold: vi.fn(), fetchHtml: vi.fn(), logger: { info: vi.fn(), warn: vi.fn() } });
    const mine = (await deps.loadCandidates()).filter((c) => rows.some((r) => r.slug === c.slug));
    expect(mine).toHaveLength(2);
    const asked: string[] = [];
    await runKpiPeriodFill({ ...deps, loadCandidates: async () => mine, fetchHtml: async (url) => { asked.push(url); return ''; }, save: async () => [] });
    expect(asked).toEqual(['https://www.chittorgarh.com/ipo/just-listed-fixture/1/']);
  });
});

describe('a ratio year on the real columns (E-ratio-cards-hidden-one-year)', () => {
  beforeEach(() => seed(PROVEN));

  it('stamps current ratio, inventory turnover and net worth, and blanks none that has no stamp', async () => {
    await db.update(schema.financialData).set({ currentRatio: '1.45', inventoryTurnover: '3.20', netWorth: '21.06' })
      .where(eq(schema.financialData.ipoId, IPO_ID));
    expect(await shown()).toMatchObject({ currentRatio: '1.45', inventoryTurnover: '3.20', netWorth: '21.06' });
    await repo.stampKpiPeriods(IPO_ID, { currentRatio: { fy: 2026, v: 1.45 }, inventoryTurnover: { fy: 2025, v: 9 }, netWorth: { fy: 2026, v: 21.06 } });
    expect((await shown()).periodYears).toEqual({ ronw: 2026, eps: 2026, currentRatio: 2026, netWorth: 2026 });
  });
});
