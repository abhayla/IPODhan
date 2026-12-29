import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { IPORepository } from '@ipodhan/shared/repositories';
import { mapBSEToScrapedIPO } from '../../src/scrapers/bse-api-scraper';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

/**
 * E-utazzo-dates-conflict: BSE's record 8177 for Utazzo Services states 24 Dec to 24 Dec while the final
 * prospectus states 28 to 30 Dec. A one-day exchange window must never replace a longer stored window.
 * The two BSE write doors are driven for real against ipodhan_test.
 */
const noRedis = { get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] };
// The production flag set for the write path (PROD-REQUIRED-TRUE), set before the modules read it.
vi.hoisted(() => {
  Object.assign(process.env, { ENABLE_DATA_CONSOLIDATION: 'true', CONSOLIDATION_PERCENTAGE: '100', ENABLE_SOURCE_TRACKING: 'true', ENABLE_CONFLICT_DETECTION: 'true' });
});
vi.mock('@ipodhan/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ipodhan/shared')>()),
  getRedisClient: () => noRedis,
}));

const DATABASE_URL = process.env.DATABASE_URL;
const IPO = '00000000-0000-4000-8000-000000081770';
const NAME = 'Zzqoneday Services Limited';

const bseRecord = (start: string, end: string) =>
  mapBSEToScrapedIPO(
    { Scrip_name: NAME, Start_Dt: `${start}T00:00:00`, End_Dt: `${end}T00:00:00`, Status: 'L', IR_flag: 'FPO', IR_FLAG_FULL: 'Fixed Price', IPO_NO: 8177, Scrip_cd: 0 },
    { IPO_NO: '8177', ScripCode: '', ScripName: NAME, Symbol: '', Issue_Period: '', Issue_Size_No_of_shares: '2776000', Price_Band: '63.00', Face_Value: '10.00', Market_Lot: '2000' }
  );

let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
const repo = () => new IPORepository(db as never, noRedis as never);

async function stored() {
  const [r] = await db.select().from(schema.ipos).where(eq(schema.ipos.id, IPO));
  return { openDate: r.openDate, closeDate: r.closeDate, status: r.status };
}

describe.skipIf(!DATABASE_URL)('a one-day exchange window never replaces a longer stored window (ipodhan_test)', () => {
  beforeAll(async () => {
    pool = createUtcPool({ ...resolveTestPoolTarget(), max: 2 });
    db = drizzle(pool, { schema });
  });
  afterAll(async () => {
    if (db) await db.delete(schema.ipos).where(eq(schema.ipos.id, IPO));
    await pool?.end();
  });
  beforeEach(async () => {
    await db.delete(schema.ipos).where(eq(schema.ipos.id, IPO));
    await db.insert(schema.ipos).values({
      id: IPO, companyName: NAME, slug: 'zzqoneday-services-limited', segment: 'SME', offeringType: 'IPO', status: 'UPCOMING',
      sector: 'Services', openDate: '2026-12-28', closeDate: '2026-12-30', priceRangeMin: '63', priceRangeMax: '63', lotSize: 2000,
    } as never);
    await db.insert(schema.fieldSources).values(
      ['openDate', 'closeDate'].map((fieldName) => ({ ipoId: IPO, tableName: 'ipos', rowKey: '', fieldName, source: 'CHITTORGARH', confidence: 100 })) as never
    );
  });

  const untouched = { openDate: '2026-12-28', closeDate: '2026-12-30', status: 'UPCOMING' };

  it('persister door (upsertIPO)', async () => {
    const { upsertIPO } = await import('../../src/services/data-persister');
    await upsertIPO(repo(), bseRecord('2026-12-24', '2026-12-24'), 'BSE', (await repo().findByIdUncached(IPO)) as never);
    expect(await stored()).toEqual(untouched);
  });

  it('consolidation door (consolidatedUpsertIPO)', async () => {
    const { createConsolidationOrchestrator, buildConsolidationDeps } = await import('../../src/services/consolidation-factory');
    const orchestrator = createConsolidationOrchestrator(repo(), buildConsolidationDeps(db, noRedis), noRedis as never);
    await orchestrator.consolidatedUpsertIPO(bseRecord('2026-12-24', '2026-12-24'), 'BSE', 100, (await repo().findByIdUncached(IPO)) as never);
    expect(await stored()).toEqual(untouched);
  });

  async function sourcedBy(source: string) {
    await db.update(schema.fieldSources).set({ source } as never).where(eq(schema.fieldSources.ipoId, IPO));
  }
  async function scrape(times: number) {
    const { createConsolidationOrchestrator, buildConsolidationDeps } = await import('../../src/services/consolidation-factory');
    const orchestrator = createConsolidationOrchestrator(repo(), buildConsolidationDeps(db, noRedis), noRedis as never);
    for (let i = 0; i < times; i += 1) {
      await orchestrator.consolidatedUpsertIPO(bseRecord('2026-12-24', '2026-12-24'), 'BSE', 100, (await repo().findByIdUncached(IPO)) as never);
    }
  }

  it('repeated cycles (the same BSE record three times) over website dates', async () => {
    await scrape(3);
    expect(await stored()).toEqual(untouched);
  });

  it('stored dates that BSE itself set earlier', async () => {
    await sourcedBy('BSE');
    await scrape(1);
    expect(await stored()).toEqual(untouched);
  });

  it('stored dates from the document', async () => {
    await sourcedBy('DRHP');
    await scrape(3);
    expect(await stored()).toEqual(untouched);
  });

  it('an issue already open stays OPEN through repeated reads (persister door)', async () => {
    await db.update(schema.ipos).set({ status: 'OPEN' } as never).where(eq(schema.ipos.id, IPO));
    const { upsertIPO } = await import('../../src/services/data-persister');
    for (let i = 0; i < 3; i += 1) {
      await upsertIPO(repo(), bseRecord('2026-12-24', '2026-12-24'), 'BSE', (await repo().findByIdUncached(IPO)) as never);
    }
    expect(await stored()).toEqual({ ...untouched, status: 'OPEN' });
  });

  // Review B1: an open data_conflicts row on openDate or closeDate makes the status updater hold
  // UPCOMING -> OPEN and OPEN -> CLOSED, so a refusal must leave none behind.
  it('the refusal leaves no open conflict that would hold the status on opening day', async () => {
    await scrape(3);
    const rows = await db.select().from(schema.dataConflicts).where(eq(schema.dataConflicts.ipoId, IPO));
    expect(rows.filter((r) => r.resolvedAt === null && ['openDate', 'closeDate', 'status'].includes(r.fieldName))).toEqual([]);
  });

  it('a longer exchange window still moves the dates (not over-blocked)', async () => {
    const { createConsolidationOrchestrator, buildConsolidationDeps } = await import('../../src/services/consolidation-factory');
    const orchestrator = createConsolidationOrchestrator(repo(), buildConsolidationDeps(db, noRedis), noRedis as never);
    await db.update(schema.fieldSources).set({ source: 'BSE' } as never).where(eq(schema.fieldSources.ipoId, IPO));
    await orchestrator.consolidatedUpsertIPO(bseRecord('2026-12-29', '2026-12-31'), 'BSE', 100, (await repo().findByIdUncached(IPO)) as never);
    expect(await stored()).toMatchObject({ openDate: '2026-12-29', closeDate: '2026-12-31' });
  });

  // Workflow 9: a real extension by one day is a new exchange date and replaces the old one.
  it('a one-day extension from the exchange moves the close date', async () => {
    await sourcedBy('BSE');
    const { createConsolidationOrchestrator, buildConsolidationDeps } = await import('../../src/services/consolidation-factory');
    const orchestrator = createConsolidationOrchestrator(repo(), buildConsolidationDeps(db, noRedis), noRedis as never);
    await orchestrator.consolidatedUpsertIPO(bseRecord('2026-12-28', '2026-12-31'), 'BSE', 100, (await repo().findByIdUncached(IPO)) as never);
    expect(await stored()).toMatchObject({ openDate: '2026-12-28', closeDate: '2026-12-31' });
  });

  // E-one-day-window-sets-closed: a website's one-day window labelled CLOSED, over a row whose close date is blank.
  const istDay = (offset: number) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);
  const websiteRecord = () => ({ ...bseRecord(istDay(-5), istDay(-5)), status: 'CLOSED' as const });

  for (const [name, openDate, status] of [
    ['two days before it opens', istDay(2), 'UPCOMING'],
    ['while it is bidding', istDay(-1), 'OPEN'],
  ] as const) {
    for (const door of ['upsertIPO', 'consolidatedUpsertIPO'] as const) {
      it(`${door}: a website one-day window does not close an IPO ${name}`, async () => {
        await db.update(schema.ipos).set({ status, openDate, closeDate: null } as never).where(eq(schema.ipos.id, IPO));
        for (let i = 0; i < 2; i += 1) {
          const current = (await repo().findByIdUncached(IPO)) as never;
          if (door === 'upsertIPO') {
            const { upsertIPO } = await import('../../src/services/data-persister');
            await upsertIPO(repo(), websiteRecord(), 'CHITTORGARH', current);
          } else {
            const { createConsolidationOrchestrator, buildConsolidationDeps } = await import('../../src/services/consolidation-factory');
            const orchestrator = createConsolidationOrchestrator(repo(), buildConsolidationDeps(db, noRedis), noRedis as never);
            await orchestrator.consolidatedUpsertIPO(websiteRecord(), 'CHITTORGARH', 100, current);
          }
        }
        expect(await stored()).toEqual({ openDate, closeDate: null, status });
      });
    }
  }

  // E-one-day-window-on-create: a row Chittorgarh creates takes no one-day window.
  // E-one-day-create-shows-upcoming: its Closed label is kept, so a finished issue never shows as upcoming.
  for (const [door, label, createdAs] of (['upsertIPO', 'consolidatedUpsertIPO'] as const).flatMap((d) => [
    [d, 'OPEN', 'UPCOMING'] as const,
    [d, 'UPCOMING', 'UPCOMING'] as const,
    [d, 'CLOSED', 'CLOSED'] as const,
  ])) {
    it(`${door}: a new row from a website one-day ${label} record keeps no dates, is ${createdAs} and takes a later window`, async () => {
      await db.delete(schema.ipos).where(eq(schema.ipos.id, IPO));
      const write = async (record: ReturnType<typeof bseRecord>, current: unknown) => {
        if (door === 'upsertIPO') {
          const { upsertIPO } = await import('../../src/services/data-persister');
          return upsertIPO(repo(), record, 'CHITTORGARH', current as never);
        }
        const { createConsolidationOrchestrator, buildConsolidationDeps } = await import('../../src/services/consolidation-factory');
        const orchestrator = createConsolidationOrchestrator(repo(), buildConsolidationDeps(db, noRedis), noRedis as never);
        return (await orchestrator.consolidatedUpsertIPO(record, 'CHITTORGARH', 100, current as never)).ipoId;
      };
      const id = await write({ ...websiteRecord(), status: label, offeringType: 'IPO', segment: 'SME' }, null);
      try {
        const [created] = await db.select().from(schema.ipos).where(eq(schema.ipos.id, id));
        expect({ openDate: created.openDate, closeDate: created.closeDate, status: created.status }).toEqual({ openDate: null, closeDate: null, status: createdAs });
        const later = { ...bseRecord(istDay(2), istDay(4)), offeringType: 'IPO' as const, segment: 'SME' as const, status: 'UPCOMING' as const };
        for (let i = 0; i < 2; i += 1) await write(later, await repo().findByIdUncached(id));
        const [after] = await db.select().from(schema.ipos).where(eq(schema.ipos.id, id));
        expect({ openDate: after.openDate, closeDate: after.closeDate }).toEqual({ openDate: istDay(2), closeDate: istDay(4) });
        console.log('AFTER_LATER_WINDOW', door, label, after.status);
      } finally {
        await db.delete(schema.ipos).where(eq(schema.ipos.id, id));
      }
    });
  }

  const persist = async (record: ReturnType<typeof bseRecord>, source: 'NSE' | 'BSE' | 'CHITTORGARH', times = 1) => {
    const { upsertIPO } = await import('../../src/services/data-persister');
    for (let i = 0; i < times; i += 1) await upsertIPO(repo(), record, source, (await repo().findByIdUncached(IPO)) as never);
  };

  // E-persister-blanks-open-date
  it('a website window that ends before the document open date leaves that date alone (persister door)', async () => {
    await sourcedBy('DRHP');
    await db.update(schema.ipos).set({ openDate: istDay(2), closeDate: null } as never).where(eq(schema.ipos.id, IPO));
    await persist({ ...bseRecord(istDay(-7), istDay(-5)), status: 'CLOSED' }, 'CHITTORGARH', 2);
    expect(await stored()).toMatchObject({ openDate: istDay(2), closeDate: null });
  });

  it('a later ordinary website window is saved after an earlier website record with no dates (persister door)', async () => {
    await db.update(schema.ipos).set({ openDate: null, closeDate: null } as never).where(eq(schema.ipos.id, IPO));
    // Tracked row, but no source has ever stated its dates: what an earlier dateless website record leaves.
    await db.delete(schema.fieldSources).where(eq(schema.fieldSources.ipoId, IPO));
    await db.insert(schema.fieldSources).values({ ipoId: IPO, tableName: 'ipos', rowKey: '', fieldName: 'lotSize', source: 'CHITTORGARH', confidence: 100 } as never);
    await persist({ ...bseRecord(istDay(2), istDay(4)), status: 'UPCOMING' }, 'CHITTORGARH');
    expect(await stored()).toMatchObject({ openDate: istDay(2), closeDate: istDay(4) });
  });

  // E-exchange-one-day-closes-early: the stored row holds one date that the record contradicts.
  for (const [name, openOffset, closeOffset, recordOffset] of [
    ['close held, open blank', null, 4, -3],
    ['open ahead, close blank', 2, null, 0],
  ] as const) {
    for (const door of ['upsertIPO', 'consolidatedUpsertIPO'] as const) {
      it(`${door}: an exchange one-day Closed record does not close an IPO (${name})`, async () => {
        const openDate = openOffset === null ? null : istDay(openOffset);
        const closeDate = closeOffset === null ? null : istDay(closeOffset);
        await db.update(schema.ipos).set({ openDate, closeDate } as never).where(eq(schema.ipos.id, IPO));
        const record = { ...bseRecord(istDay(recordOffset), istDay(recordOffset)), status: 'CLOSED' as const };
        if (door === 'upsertIPO') await persist(record, 'BSE', 2);
        else {
          const { createConsolidationOrchestrator, buildConsolidationDeps } = await import('../../src/services/consolidation-factory');
          const orchestrator = createConsolidationOrchestrator(repo(), buildConsolidationDeps(db, noRedis), noRedis as never);
          await orchestrator.consolidatedUpsertIPO(record, 'BSE', 100, (await repo().findByIdUncached(IPO)) as never);
        }
        expect(await stored()).toEqual({ openDate, closeDate, status: 'UPCOMING' });
      });
    }
  }
});
