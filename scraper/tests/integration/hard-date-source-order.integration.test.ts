import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { resolveTestPoolTarget } from '../helpers/db-safety-guard';
import { createUtcPool } from '../../../scripts/lib/pg-utc.mjs';

/**
 * Requirement 1.5 (D202), rows E-cg-new-row-no-dates and E-two-exchange-stays-open: the open and close date
 * of an upcoming or open IPO come from the best source that has read: its own exchange, then the other
 * exchange, then Chittorgarh. Every pair and reading order, through the real processIPO of each source with
 * the fields production sends (`listingExchange`, 'BOTH' from Chittorgarh on a mainboard IPO), three data
 * cycles each. The expected value is written from that order, not from the code.
 */
const noRedis = vi.hoisted(() => {
  Object.assign(process.env, { ENABLE_DATA_CONSOLIDATION: 'true', CONSOLIDATION_PERCENTAGE: '100', ENABLE_SOURCE_TRACKING: 'true', ENABLE_CONFLICT_DETECTION: 'true', LOG_LEVEL: 'silent' });
  return { eval: async () => 1, get: async () => null, set: async () => 'OK', setex: async () => 'OK', del: async () => 0, keys: async () => [], scan: async () => ['0', []] };
});
vi.mock('@ipodhan/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ipodhan/shared')>()),
  getRedisClient: () => noRedis,
}));

type Source = 'NSE' | 'BSE' | 'CHITTORGARH';
type Dates = [number, number];
const day = (offset: number) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);

const BOARDS = {
  mainboard: { segment: 'MAINBOARD', lot: 150, order: ['NSE', 'BSE', 'CHITTORGARH'] as Source[], cgExchange: 'BOTH' },
  nsesme: { segment: 'SME', lot: 1200, order: ['NSE', 'CHITTORGARH'] as Source[], cgExchange: 'NSE' },
  bsesme: { segment: 'SME', lot: 1200, order: ['BSE', 'CHITTORGARH'] as Source[], cgExchange: 'BSE' },
} as const;
type Board = keyof typeof BOARDS;
// Open-to-close windows stay within the 21 days a Chittorgarh create accepts, for every difference below.
const BASE: Record<'UPCOMING' | 'OPEN', Dates> = { UPCOMING: [20, 31], OPEN: [-1, 10] };
const DIFFS = [1, -1, 3, -3, 10, -10];

function orders<T>(items: T[]): T[][] {
  if (items.length < 2) return [items];
  return items.flatMap((x) => orders(items.filter((y) => y !== x)).map((rest) => [x, ...rest]));
}

/** Which source states which dates: every pair differing, and on three sources each one odd or all three apart. */
function scenarios(board: Board, status: 'UPCOMING' | 'OPEN') {
  const [o, c] = BASE[status];
  const sources = BOARDS[board].order;
  const out: { label: string; says: Partial<Record<Source, Dates>>; order: Source[] }[] = [];
  const add = (label: string, says: Partial<Record<Source, Dates>>) => {
    for (const order of orders(Object.keys(says) as Source[])) out.push({ label, says, order });
  };
  for (let i = 0; i < sources.length; i++) {
    for (let j = i + 1; j < sources.length; j++) {
      const [a, b] = [sources[i], sources[j]];
      for (const d of DIFFS) add(`${a}=base ${b}=close${d}`, { [a]: [o, c], [b]: [o, c + d] });
      if (status === 'UPCOMING') for (const d of [3, -3]) add(`${a}=base ${b}=both${d}`, { [a]: [o, c], [b]: [o + d, c + d] });
    }
  }
  if (sources.length === 3) {
    for (const d of DIFFS) {
      for (const odd of sources) {
        add(`${odd} odd by ${d}`, Object.fromEntries(sources.map((s) => [s, [o, s === odd ? c + d : c] as Dates])));
      }
    }
    for (const d of [1, -1]) add(`all apart ${d}`, { NSE: [o, c], BSE: [o, c + d], CHITTORGARH: [o, c - d] });
  }
  return out;
}

let pool: Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let companies = 0;
const rowsOf = async (s: ReturnType<typeof sql>) => (await db.execute(s)).rows as any[];
const orchestrators = {} as Record<Source, any>;

async function read(source: Source, record: Record<string, unknown>) {
  const result = { errors: [] as string[], fieldsConsolidated: 0, conflictsDetected: 0, avgConsolidationTimeMs: 0 };
  await orchestrators[source].processIPO({ dataSource: source, offeringType: 'IPO', priceRangeMin: 90, priceRangeMax: 95, ...record }, [], result);
  return result.errors;
}

describe.skipIf(!process.env.DATABASE_URL)('open and close date follow the source order (ipodhan_test)', () => {
  beforeAll(async () => {
    pool = createUtcPool({ ...resolveTestPoolTarget(), max: 2 });
    db = drizzle(pool, { schema });
    await db.execute(sql`DELETE FROM ipos WHERE company_name LIKE 'Qzorder%'`);
    const built = {
      NSE: (await import('../../src/scrapers/nse-scraper-orchestrator-v2')).NSEScraperOrchestratorV2,
      BSE: (await import('../../src/scrapers/bse-scraper-orchestrator-v2')).BSEScraperOrchestratorV2,
      CHITTORGARH: (await import('../../src/scrapers/chittorgarh-orchestrator-v2')).ChittorgarhScraperOrchestratorV2,
    };
    for (const [source, Orchestrator] of Object.entries(built)) {
      const o = new (Orchestrator as any)();
      o.initializeServices();
      o.restrictToStatuses(['UPCOMING', 'OPEN']);
      orchestrators[source as Source] = o;
    }
  });
  afterAll(async () => {
    if (db) await db.execute(sql`DELETE FROM ipos WHERE company_name LIKE 'Qzorder%'`);
    await pool?.end();
  });

  const blocks = (['mainboard', 'nsesme', 'bsesme'] as const).flatMap((board) => (['UPCOMING', 'OPEN'] as const).map((status) => ({ board, status })));

  it.each(blocks)('$board $status', async ({ board, status }) => {
    const { updateIPOStatuses } = await import('../../../web/lib/services/status-updater-service.js');
    const spec = BOARDS[board];
    const failures: string[] = [];
    for (const s of scenarios(board, status)) {
      // Letters only and unlike each other, so no two companies can match by name.
      const n = companies++;
      const code = [...String(n).padStart(4, '0')].map((d) => 'bcdfghjklm'[Number(d)]).join('');
      const name = `Qzorder ${code}${code} ${code} Limited`;
      const label = `${s.label} [${s.order.join('>')}]`;
      const seen: Source[] = [];
      const stored = async () =>
        (await rowsOf(sql`SELECT id, status, open_date::text AS o, close_date::text AS c FROM ipos WHERE company_name = ${name}`));
      let wrong = '';
      for (let cycle = 1; cycle <= 3 && !wrong; cycle++) {
        for (const source of s.order) {
          const [o, c] = s.says[source]!;
          const errors = await read(source, {
            companyName: name, segment: spec.segment, lotSize: spec.lot, status,
            listingExchange: source === 'CHITTORGARH' ? spec.cgExchange : source,
            openDate: day(o), closeDate: day(c),
          });
          if (!seen.includes(source)) seen.push(source);
          const best = spec.order.find((x) => seen.includes(x))!;
          const want = `${day(s.says[best]![0])}..${day(s.says[best]![1])}`;
          const rows = await stored();
          const got = rows.length === 1 ? `${rows[0].o}..${rows[0].c}` : `${rows.length} rows`;
          if (errors.length || got !== want) {
            wrong = `${label}: cycle ${cycle} after ${source}: ${got}, want ${best}'s ${want} ${errors.join('|').slice(0, 120)}`;
            break;
          }
        }
      }
      if (!wrong) {
        const [row] = await stored();
        const open = await rowsOf(sql`SELECT field_name, resolution_reason FROM data_conflicts WHERE ipo_id = ${row.id} AND resolved_at IS NULL AND field_name IN ('openDate','closeDate') AND resolution_reason IS DISTINCT FROM 'DATE_DIFFERS_SOURCE_ORDER'`);
        const listed = await rowsOf(sql`SELECT field_name, count(*)::int AS n FROM data_conflicts WHERE ipo_id = ${row.id} AND field_name IN ('openDate','closeDate') AND resolution_reason = 'DATE_DIFFERS_SOURCE_ORDER' GROUP BY field_name`);
        await updateIPOStatuses({ now: new Date(Date.parse(row.c) + 86_400_000 + 6.5 * 3_600_000) });
        const after = (await stored())[0].status;
        const best = spec.order.find((x) => seen.includes(x))!;
        const differs = Object.values(s.says).some((v) => v![1] !== s.says[best]![1]);
        if (after !== 'CLOSED') wrong = `${label}: ${after} the day after the shown close date`;
        else if (open.length) wrong = `${label}: open dispute ${JSON.stringify(open)}`;
        else if (listed.some((l) => l.n > 1)) wrong = `${label}: the differing date is listed more than once ${JSON.stringify(listed)}`;
        else if (differs && !listed.some((l) => l.field_name === 'closeDate')) wrong = `${label}: the differing close date is not listed`;
      }
      if (wrong) failures.push(wrong);
      await db.execute(sql`DELETE FROM ipos WHERE company_name = ${name}`);
    }
    expect({ failed: failures.length, first: failures.slice(0, 15) }).toEqual({ failed: 0, first: [] });
  }, 600_000);

  async function fresh() {
    await db.execute(sql`DELETE FROM ipos WHERE company_name LIKE 'Qzorder%'`);
    const n = companies++;
    const code = [...String(n).padStart(4, '0')].map((d) => 'bcdfghjklm'[Number(d)]).join('');
    const name = `Qzorder ${code}${code} ${code} Limited`;
    const stored = async () => {
      const [row] = await rowsOf(sql`SELECT open_date::text AS o, close_date::text AS c FROM ipos WHERE company_name = ${name}`);
      return `${row.o}..${row.c}`;
    };
    const says = (source: Source, o: number, c: number) =>
      read(source, {
        companyName: name, segment: 'MAINBOARD', lotSize: 150, status: 'UPCOMING',
        listingExchange: source === 'CHITTORGARH' ? 'BOTH' : source, openDate: day(o), closeDate: day(c),
      });
    return { name, stored, says };
  }

  it('a document read again does not put its older date back over the exchange', async () => {
    const { upsertIPO } = await import('../../src/services/data-persister');
    const { IPORepository } = await import('@ipodhan/shared/repositories/ipo-repository');
    const repository = new IPORepository(db as any, noRedis as any);
    const { name, stored, says } = await fresh();
    const document = () =>
      upsertIPO(repository, {
        companyName: name, segment: 'MAINBOARD', offeringType: 'IPO', status: 'UPCOMING', listingExchange: 'BOTH',
        openDate: day(20), closeDate: day(31),
      } as never, 'DRHP');
    await says('CHITTORGARH', 20, 31);
    await document();
    await says('NSE', 20, 33);
    expect(await stored()).toBe(`${day(20)}..${day(33)}`);
    for (let cycle = 0; cycle < 2; cycle++) {
      await document();
      expect(await stored()).toBe(`${day(20)}..${day(33)}`);
    }
  });

  it.each([
    { wrong: 'both dates past on an upcoming IPO', o: -10, c: -3 },
    { wrong: 'close before open', o: 20, c: 18 },
    { wrong: 'an open date before today on an upcoming IPO', o: -2, c: 31 },
    { wrong: 'a window longer than 21 days', o: 20, c: 60 },
  ])('a one-off implausible website date is held: $wrong', async ({ o, c }) => {
    const { stored, says } = await fresh();
    await says('CHITTORGARH', 20, 31);
    await says('CHITTORGARH', o, c);
    expect(await stored()).toBe(`${day(20)}..${day(31)}`);
  });
});
