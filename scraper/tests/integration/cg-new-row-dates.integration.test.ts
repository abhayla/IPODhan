import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

/**
 * E-cg-new-row-no-dates: a new IPO first read from Chittorgarh was stored without open and close date,
 * which only arrived with the next Chittorgarh read, hours later. Driven through the regular step.
 */
const noRedis = vi.hoisted(() => {
  Object.assign(process.env, { ENABLE_DATA_CONSOLIDATION: 'true', CONSOLIDATION_PERCENTAGE: '100', ENABLE_SOURCE_TRACKING: 'true', ENABLE_CONFLICT_DETECTION: 'true' });
  return { eval: async () => 1, get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] };
});
vi.mock('@ipodhan/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ipodhan/shared')>()),
  getRedisClient: () => noRedis,
}));

const day = (offset: number) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);
const CASES = [
  { board: 'MAINBOARD', name: 'Zzqcgdmain Industries Limited', status: 'UPCOMING', open: 3, close: 5 },
  { board: 'SME', name: 'Zzqcgdsme Industries Limited', status: 'OPEN', open: -1, close: 2 },
] as const;

let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;

describe.skipIf(!process.env.DATABASE_URL)('a new Chittorgarh IPO has its dates from the first read (ipodhan_test)', () => {
  const clean = async () => {
    for (const c of CASES) await db.delete(schema.ipos).where(eq(schema.ipos.companyName, c.name));
  };
  beforeAll(async () => {
    pool = createUtcPool({ ...resolveTestPoolTarget(), max: 2 });
    db = drizzle(pool, { schema });
    await clean();
  });
  afterAll(async () => {
    if (db) await clean();
    await pool?.end();
  });

  it.each(CASES)('$board $status', async (c) => {
    const { ChittorgarhScraperOrchestratorV2 } = await import('../../src/scrapers/chittorgarh-orchestrator-v2');
    const orchestrator = new ChittorgarhScraperOrchestratorV2() as any;
    orchestrator.initializeServices();
    orchestrator.restrictToStatuses(['UPCOMING', 'OPEN']);
    const result = { errors: [] as string[], fieldsConsolidated: 0, conflictsDetected: 0, avgConsolidationTimeMs: 0 };
    await orchestrator.processIPO(
      { dataSource: 'CHITTORGARH', companyName: c.name, segment: c.board, offeringType: 'IPO', status: c.status, openDate: day(c.open), closeDate: day(c.close), priceRangeMin: 90, priceRangeMax: 95, lotSize: c.board === 'SME' ? 1200 : 150 },
      [],
      result
    );
    expect(result.errors).toEqual([]);
    const [row] = await db.select().from(schema.ipos).where(eq(schema.ipos.companyName, c.name));
    expect({ openDate: row.openDate, closeDate: row.closeDate, status: row.status }).toEqual({ openDate: day(c.open), closeDate: day(c.close), status: c.status });
    for (const fieldName of ['openDate', 'closeDate']) {
      const [sourced] = await db.select().from(schema.fieldSources).where(and(eq(schema.fieldSources.ipoId, row.id), eq(schema.fieldSources.fieldName, fieldName)));
      expect(sourced?.source).toBe('CHITTORGARH');
    }
  });
});

/**
 * Coordinator ruling on E-cg-new-row-no-dates (D202): on an upcoming or open IPO one plausible reading of
 * its own exchange replaces a Chittorgarh date, and a later Chittorgarh read never replaces it.
 */
const BOARDS = [
  { board: 'mainboard', segment: 'MAINBOARD', exchange: 'NSE', exchanges: ['NSE', 'BSE'], lot: 150 },
  { board: 'nsesme', segment: 'SME', exchange: 'NSE', exchanges: ['NSE'], lot: 1200 },
  { board: 'bsesme', segment: 'SME', exchange: 'BSE', exchanges: ['BSE'], lot: 1200 },
] as const;
const SHIFTS = [
  { kind: 'close+1', status: 'UPCOMING', from: [3, 5], to: [3, 6], cgReads: 1 },
  { kind: 'close+3', status: 'UPCOMING', from: [3, 5], to: [3, 8], cgReads: 2 },
  { kind: 'close-1', status: 'UPCOMING', from: [3, 6], to: [3, 5], cgReads: 1 },
  { kind: 'both+1', status: 'UPCOMING', from: [3, 5], to: [4, 6], cgReads: 2 },
  { kind: 'open-1', status: 'UPCOMING', from: [3, 5], to: [2, 5], cgReads: 2 },
  { kind: 'close+1', status: 'OPEN', from: [-1, 2], to: [-1, 3], cgReads: 2 },
  { kind: 'close+3', status: 'OPEN', from: [-1, 2], to: [-1, 5], cgReads: 1 },
] as const;
const WORDS = ['Aaro', 'Bice', 'Cole', 'Dune', 'Elmo', 'Fenn', 'Gale', 'Hoya', 'Iris', 'Jute', 'Kite', 'Lark', 'Moss', 'Nave', 'Opal', 'Pine', 'Quill', 'Reed', 'Sage', 'Teak', 'Vale'];
const EXCHANGE_CASES = BOARDS.flatMap((b, i) =>
  SHIFTS.map((s, j) => ({ ...b, ...s, name: `${WORDS[i * SHIFTS.length + j]} Zzqxdt Industries Limited` }))
);

describe.skipIf(!process.env.DATABASE_URL)('an exchange date replaces a Chittorgarh date (ipodhan_test)', () => {
  const clean = async () => {
    for (const c of EXCHANGE_CASES) await db.delete(schema.ipos).where(eq(schema.ipos.companyName, c.name));
  };
  beforeAll(async () => {
    pool = createUtcPool({ ...resolveTestPoolTarget(), max: 2 });
    db = drizzle(pool, { schema });
    await clean();
  });
  afterAll(async () => {
    if (db) await clean();
    await pool?.end();
  });

  const read = async (source: 'CHITTORGARH' | 'NSE' | 'BSE', record: Record<string, unknown>) => {
    const Orchestrator: any =
      source === 'NSE'
        ? (await import('../../src/scrapers/nse-scraper-orchestrator-v2')).NSEScraperOrchestratorV2
        : source === 'BSE'
          ? (await import('../../src/scrapers/bse-scraper-orchestrator-v2')).BSEScraperOrchestratorV2
          : (await import('../../src/scrapers/chittorgarh-orchestrator-v2')).ChittorgarhScraperOrchestratorV2;
    const orchestrator = new Orchestrator();
    orchestrator.initializeServices();
    orchestrator.restrictToStatuses(['UPCOMING', 'OPEN']);
    const result = { errors: [] as string[], fieldsConsolidated: 0, conflictsDetected: 0, avgConsolidationTimeMs: 0 };
    await orchestrator.processIPO({ dataSource: source, offeringType: 'IPO', priceRangeMin: 90, priceRangeMax: 95, ...record }, [], result);
    expect(result.errors).toEqual([]);
  };
  const stored = async (name: string) => {
    const [row] = await db.select().from(schema.ipos).where(eq(schema.ipos.companyName, name));
    return { openDate: row.openDate, closeDate: row.closeDate };
  };

  it.each(EXCHANGE_CASES)('$board $status $kind after $cgReads Chittorgarh read(s)', async (c) => {
    const base = { companyName: c.name, segment: c.segment, lotSize: c.lot, listingExchange: c.exchanges.length > 1 ? 'BOTH' : c.exchanges[0], offeringType: 'IPO', status: c.status };
    const website = { ...base, openDate: day(c.from[0]), closeDate: day(c.from[1]) };
    const exchange = { ...base, openDate: day(c.to[0]), closeDate: day(c.to[1]) };
    for (let i = 0; i < c.cgReads; i++) await read('CHITTORGARH', website);

    await read(c.exchange, exchange);
    expect(await stored(c.name)).toEqual({ openDate: exchange.openDate, closeDate: exchange.closeDate });

    await read('CHITTORGARH', website);
    expect(await stored(c.name)).toEqual({ openDate: exchange.openDate, closeDate: exchange.closeDate });
  }, 60000);

  const extra = async (name: string) => {
    await db.delete(schema.ipos).where(eq(schema.ipos.companyName, name));
    return name;
  };
  const statusOnceClosed = async (name: string, daysAhead: number) => {
    const { updateIPOStatuses } = await import('../../../web/lib/services/status-updater-service.js');
    await updateIPOStatuses({ now: new Date(Date.now() + daysAhead * 86_400_000) });
    const [row] = await db.select().from(schema.ipos).where(eq(schema.ipos.companyName, name));
    await db.delete(schema.ipos).where(eq(schema.ipos.companyName, name));
    return row.status;
  };

  it.each([
    { exchange: 'NSE', exchanges: ['NSE'], segment: 'SME', cgClose: 3, word: 'Wren' },
    { exchange: 'NSE', exchanges: ['NSE', 'BSE'], segment: 'MAINBOARD', cgClose: 5, word: 'Yew' },
    { exchange: 'BSE', exchanges: ['BSE'], segment: 'SME', cgClose: 3, word: 'Zinc' },
  ] as const)('$exchange $segment closes on its date while Chittorgarh still differs', async (c) => {
    const name = await extra(`${c.word} Zzqxdt Closing Limited`);
    const base = { companyName: name, segment: c.segment, lotSize: c.segment === 'SME' ? 1200 : 150, listingExchange: c.exchanges.length > 1 ? 'BOTH' : c.exchanges[0], status: 'OPEN', openDate: day(-1) };
    const website = { ...base, closeDate: day(c.cgClose) };
    await read('CHITTORGARH', website);
    await read(c.exchange, { ...base, closeDate: day(2) });
    await read('CHITTORGARH', website);
    expect((await stored(name)).closeDate).toBe(day(2));
    expect(await statusOnceClosed(name, 3)).toBe('CLOSED');
  }, 60000);

  it('BSE alone does not replace a mainboard date Chittorgarh and NSE agree on', async () => {
    const name = await extra('Aaro Zzqxdt Agreed Limited');
    const base = { companyName: name, segment: 'MAINBOARD', lotSize: 150, listingExchange: 'BOTH', status: 'UPCOMING', openDate: day(3) };
    await read('CHITTORGARH', { ...base, closeDate: day(5) });
    await read('NSE', { ...base, closeDate: day(5) });
    await read('BSE', { ...base, closeDate: day(8) });
    await read('BSE', { ...base, closeDate: day(8) });
    expect((await stored(name)).closeDate).toBe(day(5));
    await db.delete(schema.ipos).where(eq(schema.ipos.companyName, name));
  }, 60000);
});
