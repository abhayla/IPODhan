import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { IPORepository } from '@ipodhan/shared/repositories';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import { readAdminFieldVersion, writeAdminFieldValue } from '@ipodhan/shared/services/admin-field-write';
import { attachHeldCurrentPrices } from '@ipodhan/shared/services/held-current-price';
import { servedCurrentQuotes } from '@ipodhan/shared/utils/current-quote';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { createNoopRedisClient } from '../../scripts/lib/repair-tool';

/** Requirement 1.29 (Workflow 1): a price and its time belong together when the admin sets a price after listing. */
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const clear = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'r129-%'`);

const OLD = new Date('2026-12-28T10:00:00Z');
const NEW = new Date('2026-12-29T05:00:00Z');
const NOW = new Date('2026-12-29T06:00:00Z');

const VENUES = [
  { name: 'mainboard', segment: 'MAINBOARD', exchanges: '["NSE","BSE"]' },
  { name: 'nse-sme', segment: 'SME', exchanges: '["NSE"]' },
  { name: 'bse-sme', segment: 'SME', exchanges: '["BSE"]' },
] as const;

type Venue = (typeof VENUES)[number];

async function seed(v: Venue, opts: { locked?: boolean; held?: Array<[string, string]> } = {}): Promise<string> {
  const slug = `r129-${v.name}`;
  const [row] = await q(sql`INSERT INTO ipos (company_name, slug, status, segment, offering_type, listing_date, listing_exchanges, current_price, current_price_updated_at, scraper_locked)
    VALUES (${slug}, ${slug}, 'LISTED', ${v.segment}, 'IPO', '2026-12-01', ${v.exchanges}::jsonb, 90, '2026-12-28 10:00:00', ${opts.locked ?? false}) RETURNING id`);
  const id = row.id as string;
  await q(sql`INSERT INTO listing_performance (ipo_id, company_name, listing_date, issue_price, listing_price, listing_open_price, data_source,
      current_price_nse, current_price_nse_as_of, current_price_bse, current_price_bse_as_of, current_price, current_gain_percent)
    VALUES (${id}::uuid, ${slug}, '2026-12-01', 80, 85, 85, 'SCRAPER', 90, '2026-12-28 10:00:00', 89, '2026-12-28 09:00:00', 90, 12.50)`);
  for (const [table, field] of opts.held ?? []) {
    await q(sql`INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected) VALUES (${id}::uuid, ${table}, ${field}, true)`);
  }
  return id;
}

async function adminSave(id: string, tableName: string, fieldName: string, value: unknown, mode: 'typed' | 'holdShown' = 'typed') {
  const version = await readAdminFieldVersion(db as never, id, tableName, fieldName);
  const result = await writeAdminFieldValue(db as never, {
    ipoId: id, tableName, fieldName, value,
    mode: mode === 'typed' ? { kind: 'typed', sourceNote: 'exchange page' } : { kind: 'holdShown' },
    expectedVersion: version!.version, actor: { name: 'r129-admin', adminId: 'admin-it' }, entryPoint: 'test',
  } as never);
  expect(result.kind).toBe('OK');
}

const text = async (id: string) => (await q(sql`SELECT i.current_price::float8 AS price, i.current_price_updated_at::text AS at,
    p.current_price_nse::float8 AS nse, p.current_price_nse_as_of::text AS "nseAt", p.current_price_bse::float8 AS bse, p.current_price_bse_as_of::text AS "bseAt",
    p.current_price::float8 AS headline
  FROM ipos i JOIN listing_performance p ON p.ipo_id = i.id WHERE i.id = ${id}::uuid`))[0];

const ipoRepo = () => new IPORepository(db as never, createNoopRedisClient() as never);
const lpRepo = () => new ListingPerformanceRepository(db as never, createNoopRedisClient() as never);
const jobWritesQuotes = (id: string, price: number) =>
  lpRepo().writeCurrentQuotes({ ipoId: id, now: NOW, nse: { price, asOf: NEW }, bse: { price: price - 1, asOf: NEW } });

/** What the tracker is given: the stored row, the admin's hold applied, then the one reader rule. */
async function shown(id: string, now = NOW) {
  const rows = await q(sql`SELECT ipo_id AS "ipoId", current_price_nse AS "currentPriceNse", current_price_nse_as_of::text AS "currentPriceNseAsOf",
      current_price_bse AS "currentPriceBse", current_price_bse_as_of::text AS "currentPriceBseAsOf", current_gain_percent AS "currentGainPercent",
      share_action_ex_date::text AS "shareActionExDate" FROM listing_performance WHERE ipo_id = ${id}::uuid`);
  const [row] = await attachHeldCurrentPrices(db as never, rows as never, (r: any) => r.ipoId);
  const s = servedCurrentQuotes(row as never, now);
  return { price: s.price, asOf: s.asOf, gain: s.gainPercent };
}

/** The two columns the listings pages print. */
async function columns(id: string) {
  const rows = await q(sql`SELECT ipo_id AS "ipoId", current_price_nse AS "currentPriceNse", current_price_nse_as_of::text AS "currentPriceNseAsOf",
      current_price_bse AS "currentPriceBse", current_price_bse_as_of::text AS "currentPriceBseAsOf", share_action_ex_date::text AS "shareActionExDate"
    FROM listing_performance WHERE ipo_id = ${id}::uuid`);
  const [row] = await attachHeldCurrentPrices(db as never, rows as never, (r: any) => r.ipoId);
  const s = servedCurrentQuotes(row as never, NOW);
  return { nse: s.priceNse, bse: s.priceBse };
}

beforeAll(async () => { db = await getTestDb(); });
beforeEach(async () => { await clear(); });
afterAll(async () => { await clear(); await cleanupTestDb(); });

describe.each(VENUES)('requirement 1.29 on Postgres: $name', (v) => {
  it('T1 an admin price saved without a time shows no old time', async () => {
    const id = await seed(v);
    await adminSave(id, 'ipos', 'currentPrice', '111');
    expect(await text(id)).toMatchObject({ price: 111, at: null });
    expect(await shown(id)).toEqual({ price: 111, asOf: null, gain: 38.75 });
  });

  it('T2 a time the admin saves after the price is kept and shown', async () => {
    const id = await seed(v);
    await adminSave(id, 'ipos', 'currentPrice', '111');
    await adminSave(id, 'ipos', 'currentPriceUpdatedAt', '2026-12-29T05:30:00.000Z');
    expect(await text(id)).toMatchObject({ price: 111, at: '2026-12-29 05:30:00' });
    expect(await shown(id)).toEqual({ price: 111, asOf: '2026-12-29T05:30:00.000Z', gain: 38.75 });
  });

  it('T3 holding the shown value keeps its time', async () => {
    const id = await seed(v);
    await adminSave(id, 'ipos', 'currentPrice', undefined, 'holdShown');
    expect(await text(id)).toMatchObject({ price: 90, at: '2026-12-28 10:00:00' });
    expect(await shown(id)).toEqual({ price: 90, asOf: OLD.toISOString(), gain: 12.5 });
  });

  it('T4 an admin exchange quote saved without a time shows no old time, and is shown', async () => {
    const id = await seed(v);
    await adminSave(id, 'listing_performance', 'currentPriceBse', '120');
    expect(await text(id)).toMatchObject({ bse: 120, bseAt: null });
    expect(await shown(id)).toEqual({ price: 120, asOf: null, gain: 50 });
  });

  it('T13 a held price is in the column of every exchange the IPO lists on', async () => {
    const id = await seed(v);
    await adminSave(id, 'ipos', 'currentPrice', '111');
    expect(await columns(id)).toEqual({ nse: v.exchanges.includes('NSE') ? 111 : 90, bse: v.exchanges.includes('BSE') ? 111 : 89 });
  });

  it('T14 a held quote of one exchange leaves the other exchange its own quote', async () => {
    const id = await seed(v);
    await adminSave(id, 'listing_performance', 'currentPriceBse', '120');
    expect(await columns(id)).toEqual({ nse: 90, bse: 120 });
  });

  it('T15 price then time, both opened before either was saved, saves both', async () => {
    const id = await seed(v);
    const price = await readAdminFieldVersion(db as never, id, 'ipos', 'currentPrice');
    const time = await readAdminFieldVersion(db as never, id, 'ipos', 'currentPriceUpdatedAt');
    for (const [fieldName, value, version] of [['currentPrice', '111', price!.version], ['currentPriceUpdatedAt', '2026-12-29T05:30:00.000Z', time!.version]]) {
      const r = await writeAdminFieldValue(db as never, {
        ipoId: id, tableName: 'ipos', fieldName, value, mode: { kind: 'typed', sourceNote: 'exchange page' },
        expectedVersion: version, actor: { name: 'r129-admin', adminId: 'admin-it' }, entryPoint: 'test',
      } as never);
      expect(r.kind).toBe('OK');
    }
    expect(await text(id)).toMatchObject({ price: 111, at: '2026-12-29 05:30:00' });
  });

  it('T5 a held price gets no exchange price and no exchange time', async () => {
    const id = await seed(v, { held: [['ipos', 'currentPrice']] });
    const r = await ipoRepo().updateReportingHolds(id, { currentPrice: '95.00', currentPriceUpdatedAt: NEW } as never);
    expect(r.dropped.sort()).toEqual(['currentPrice', 'currentPriceUpdatedAt']);
    expect(await text(id)).toMatchObject({ price: 90, at: '2026-12-28 10:00:00' });
  });

  it('T6 a hold on the time alone also holds the price, on every save path', async () => {
    const id = await seed(v, {
      held: [['ipos', 'currentPriceUpdatedAt'], ['listing_performance', 'currentPriceNseAsOf'], ['listing_performance', 'currentPriceBseAsOf']],
    });
    await ipoRepo().update(id, { currentPrice: '95.00' } as never);
    await jobWritesQuotes(id, 100);
    expect(await text(id)).toEqual({ price: 90, at: '2026-12-28 10:00:00', nse: 90, nseAt: '2026-12-28 10:00:00', bse: 89, bseAt: '2026-12-28 09:00:00', headline: 90 });
  });

  it('T7 a refused exchange price never reaches the stored headline', async () => {
    const id = await seed(v, { held: [['listing_performance', 'currentPriceNse']] });
    await lpRepo().writeCurrentQuotes({ ipoId: id, now: NOW, nse: { price: 200, asOf: NEW } });
    expect(await text(id)).toMatchObject({ nse: 90, headline: 90 });
  });

  it('T8 a locked IPO gets no new price anywhere', async () => {
    const id = await seed(v, { locked: true });
    await ipoRepo().updateReportingHolds(id, { currentPrice: '95.00', currentPriceUpdatedAt: NEW } as never);
    await jobWritesQuotes(id, 100);
    await lpRepo().writeDayPrices(id, { exchange: 'NSE', close: 100, previousClose: 99, dayLow: 98, dayHigh: 101, volume: 10, sinceListing: null } as never);
    expect(await text(id)).toEqual({ price: 90, at: '2026-12-28 10:00:00', nse: 90, nseAt: '2026-12-28 10:00:00', bse: 89, bseAt: '2026-12-28 09:00:00', headline: 90 });
    expect((await q(sql`SELECT last_traded_price FROM listing_performance WHERE ipo_id = ${id}::uuid`))[0].last_traded_price).toBeNull();
  });

  it('T9 a held price is still shown after the 7 days an exchange quote lasts', async () => {
    const id = await seed(v);
    await adminSave(id, 'ipos', 'currentPrice', '111');
    expect(await shown(id, new Date('2027-01-20T06:00:00Z'))).toEqual({ price: 111, asOf: null, gain: 38.75 });
  });

  it('T10 a held empty price shows blank, not the exchange quote', async () => {
    const id = await seed(v);
    await q(sql`UPDATE ipos SET current_price = NULL, current_price_updated_at = NULL WHERE id = ${id}::uuid`);
    await q(sql`INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected) VALUES (${id}::uuid, 'ipos', 'currentPrice', true)`);
    expect(await shown(id)).toEqual({ price: null, asOf: null, gain: null });
  });

  it('T11 without hold or lock the price is written and shown as before', async () => {
    const id = await seed(v);
    await ipoRepo().updateReportingHolds(id, { currentPrice: '95.00', currentPriceUpdatedAt: NEW } as never);
    await jobWritesQuotes(id, 100);
    expect(await text(id)).toMatchObject({ price: 95, at: '2026-12-29 05:00:00', nse: 100, bse: 99, headline: 100 });
    expect(await shown(id)).toEqual({ price: 100, asOf: NEW.toISOString(), gain: 25 });
  });

  it('T12 a share action in force still blanks a held price', async () => {
    const id = await seed(v);
    await adminSave(id, 'ipos', 'currentPrice', '111');
    await q(sql`UPDATE listing_performance SET share_action_ex_date = '2026-12-20', share_action_note = 'split' WHERE ipo_id = ${id}::uuid`);
    expect(await shown(id)).toEqual({ price: null, asOf: null, gain: null });
  });
});
