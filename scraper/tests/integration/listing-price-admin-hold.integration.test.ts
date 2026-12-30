import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { ListingPerformanceRepository } from '@ipodhan/shared/repositories/listing-performance-repository';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { listingDayWriter, loadListingDayRows } from '../../src/services/listing-day-price-store';
import { runListingDayPrices, selectListingDayCandidates } from '../../src/scrapers/listing-day-price-step';
import type { DailyFileRead, DailyRow, Exchange } from '../../src/services/listing-day-price';
import { createNoopRedisClient } from '../../scripts/lib/repair-tool';
import { updateListingPerformance } from '../../src/scrapers/listing-performance-updater';

const net = vi.hoisted(() => ({ rows: [] as unknown[], file: 'absent' as 'absent' | unknown[], sent: [] as string[] }));
vi.mock('../../src/scrapers/chittorgarh-listing-scraper.js', () => ({ fetchChittorgarhListingRows: async () => net.rows }));
vi.mock('../../src/scrapers/chittorgarh-detail-sector.js', () => ({ fetchChittorgarhDetailHtml: async () => { throw new Error('no network in tests'); } }));
vi.mock('../../src/scrapers/exchange-daily-file.js', () => ({
  fetchDailyFile: async (exchange: string) =>
    net.file === 'absent'
      ? { state: 'absent' }
      : { state: 'ok', url: 'https://example.test/file.csv', rows: (net.file as Array<{ exchange: string }>).filter((r) => r.exchange === exchange) },
}));
vi.mock('../../src/scrapers/share-action-step.js', () => ({ runShareActions: async () => ({ skippedDays: [], errors: [] }) }));
vi.mock('../../src/services/owner-notify.js', () => ({ sendOwnerAlert: async (_s: string, title: string) => { net.sent.push(title); return { sent: true }; } }));
vi.mock('@ipodhan/shared/cache/redis-client', async () => {
  const { createNoopRedisClient: noop } = await import('../../scripts/lib/repair-tool');
  const client = noop();
  return { getRedisClient: () => client };
});

/** Row W1-10, D233: the exchange's listing price wins over an admin's; a closing price an admin holds stays. */
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const clear = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'd233-%'`);

const DAY = '2026-12-24';
const fileRow = (over: Partial<DailyRow> = {}): DailyRow => ({
  exchange: 'NSE', date: DAY, isin: 'INE1OFO01027', scripCode: '', symbol: 'HARITIND', series: 'ST',
  open: 63, high: 66, low: 59, close: 59.85, prevClose: 60, ...over,
});

const alerts: Array<{ title: string; body: string }> = [];
const claims = new Set<string>();
const alertDeps = {
  send: async (_s: 'P2', title: string, opts: { body?: string }) => {
    alerts.push({ title, body: opts.body ?? '' });
    return { sent: true as const };
  },
  isClaimed: async (key: string) => claims.has(key),
  claim: async (key: string) => { claims.add(key); },
};

interface Seed {
  slug: string;
  locked?: boolean;
  held?: string[];
  price?: number | null;
  close?: number | null;
}

async function seed({ slug, locked = false, held = [], price = 70, close = 71 }: Seed): Promise<void> {
  await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, listing_date, isin, symbol, listing_exchanges, scraper_locked)
    VALUES (${slug}, ${slug}, 'LISTED', 'IPO', ${DAY}, 'INE1OFO01027', 'HARITIND', '["NSE"]'::jsonb, ${locked})`);
  await q(sql`INSERT INTO listing_performance (ipo_id, company_name, listing_date, issue_price, listing_price, listing_open_price, listing_close_price, listing_gain_percent, data_source)
    SELECT id, company_name, listing_date, 60, ${price ?? 0}, ${price}, ${close}, ${price === null ? null : (((price - 60) / 60) * 100).toFixed(2)}, 'SCRAPER'
      FROM ipos WHERE slug = ${slug}`);
  for (const field of held) {
    await q(sql`INSERT INTO field_protection_metadata (ipo_id, table_name, field_name, is_protected)
      SELECT id, 'listing_performance', ${field}, true FROM ipos WHERE slug = ${slug}`);
    await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence)
      SELECT id, 'listing_performance', ${field}, 'ADMIN'::scraper_source, 100 FROM ipos WHERE slug = ${slug}
      ON CONFLICT DO NOTHING`);
  }
}

async function stored(slug: string) {
  const [r] = await q(sql`SELECT p.listing_price::float8 AS price, p.listing_open_price::float8 AS open, p.listing_close_price::float8 AS close,
      p.listing_high_price::float8 AS high, p.listing_low_price::float8 AS low, p.listing_gain_percent::float8 AS gain, p.issue_price::float8 AS issue, i.scraper_locked AS locked
    FROM ipos i JOIN listing_performance p ON p.ipo_id = i.id WHERE i.slug = ${slug}`);
  return r;
}

async function run(slug: string, rows: DailyRow[] | 'absent' | 'failed' = [fileRow()], redis: unknown = createNoopRedisClient()) {
  const all = (await loadListingDayRows()).filter((r) => r.slug === slug);
  const fetchFile = async (exchange: Exchange): Promise<DailyFileRead> => {
    if (rows === 'absent') return { state: 'absent' };
    if (rows === 'failed') return { state: 'failed', reason: 'HTTP 503' };
    return { state: 'ok', url: 'https://example.test/nse.csv', rows: rows.filter((r) => r.exchange === exchange) };
  };
  return runListingDayPrices(selectListingDayCandidates(all, '2026-12-28', 45), {
    today: '2026-12-28',
    fetchFile,
    write: listingDayWriter(redis as never, () => new Date(), alertDeps),
  });
}

describe.skipIf(!process.env.DATABASE_URL)('the exchange listing price wins over an admin value (D233)', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await clear();
  });
  beforeEach(async () => {
    await clear();
    alerts.length = 0;
    claims.clear();
  });
  afterAll(async () => { await clear(); await cleanupTestDb(); });

  it('replaces a listing price held field by field, alerts once, and keeps a held close', async () => {
    await seed({ slug: 'd233-held', held: ['listingPrice', 'listingOpenPrice', 'listingClosePrice'] });
    const first = await run('d233-held');
    expect(await stored('d233-held')).toMatchObject({ price: 63, open: 63, close: 71, gain: 5, issue: 60 });
    expect(alerts).toHaveLength(1);
    expect(alerts[0].title).toContain('d233-held');
    expect(alerts[0].body).toContain('70');
    expect(alerts[0].body).toContain('63');
    expect(first.changed).toEqual(['d233-held open 70 -> 63 (NSE)']);
    const [src] = await q(sql`SELECT s.source::text AS source, s.previous_value AS prev FROM field_sources s JOIN ipos i ON i.id = s.ipo_id
      WHERE i.slug = 'd233-held' AND s.field_name = 'listingPrice'`);
    expect(src).toEqual({ source: 'NSE', prev: '70.00' });
    const [audit] = await q(sql`SELECT a.old_value AS old, a.new_value AS new FROM audit_logs a JOIN ipos i ON i.id = a.ipo_id WHERE i.slug = 'd233-held'`);
    expect(audit).toEqual({ old: '70.00', new: '63.00' });

    await run('d233-held');
    expect(alerts).toHaveLength(1);
    expect(await stored('d233-held')).toMatchObject({ price: 63, close: 71 });
  });

  it('replaces the listing price of a locked IPO and leaves its close and the lock', async () => {
    await seed({ slug: 'd233-locked', locked: true });
    const summary = await run('d233-locked');
    expect(await stored('d233-locked')).toMatchObject({ price: 63, open: 63, close: 71, high: 66, gain: 5, issue: 60, locked: true });
    expect(alerts).toHaveLength(1);
    expect(summary.changed).toEqual(['d233-locked open 70 -> 63 (NSE)']);
    await run('d233-locked');
    expect(alerts).toHaveLength(1);
  });

  it('gives no alert and no change when the admin price equals the file', async () => {
    await seed({ slug: 'd233-equal', held: ['listingPrice', 'listingOpenPrice'], price: 63 });
    await run('d233-equal');
    expect(await stored('d233-equal')).toMatchObject({ price: 63, open: 63, close: 59.85 });
    expect(alerts).toHaveLength(0);
  });

  it.each([
    ['absent file', 'absent' as const],
    ['failed read', 'failed' as const],
    ['zero price', [fileRow({ open: 0 })]],
    ['garbage price', [fileRow({ open: Number('-') })]],
    ['blank price', [fileRow({ open: Number('') })]],
  ])('changes nothing and alerts nobody on %s', async (_name, rows) => {
    await seed({ slug: 'd233-nofile', locked: true, held: ['listingPrice', 'listingOpenPrice'] });
    await run('d233-nofile', rows);
    expect(await stored('d233-nofile')).toMatchObject({ price: 70, open: 70, close: 71, gain: 16.67 });
    expect(alerts).toHaveLength(0);
  });

  it('leaves an IPO with no admin hold as before: open, close, high and gain follow the file', async () => {
    await seed({ slug: 'd233-free' });
    const summary = await run('d233-free');
    expect(await stored('d233-free')).toMatchObject({ price: 63, open: 63, close: 59.85, high: 66, gain: 5, issue: 60 });
    expect(alerts).toHaveLength(0);
    expect(summary.changed).toEqual(['d233-free open 70 -> 63, close 71 -> 59.85 (NSE)']);
  });

  it('does not report a held close as replaced', async () => {
    await seed({ slug: 'd233-closeheld', held: ['listingClosePrice'], price: 63 });
    const summary = await run('d233-closeheld');
    expect(await stored('d233-closeheld')).toMatchObject({ close: 71 });
    expect(summary.changed).toEqual([]);
  });

  it('writes nothing to a hidden IPO, reports nothing and alerts nobody', async () => {
    await seed({ slug: 'd233-hidden', held: ['listingPrice', 'listingOpenPrice'] });
    await q(sql`UPDATE ipos SET hidden_at = now() WHERE slug = 'd233-hidden'`);
    const summary = await run('d233-hidden');
    expect(await stored('d233-hidden')).toMatchObject({ price: 70, close: 71 });
    expect(alerts).toHaveLength(0);
    expect(summary.changed).toEqual([]);
    expect(summary.written).toEqual([]);
  });

  it('fills the blank price, high, low and close of a locked IPO from the file, with no alert', async () => {
    await seed({ slug: 'd233-lockblank', locked: true, price: null, close: null });
    const summary = await run('d233-lockblank');
    expect(await stored('d233-lockblank')).toMatchObject({ price: 63, open: 63, close: 59.85, high: 66, low: 59, gain: 5, issue: 60, locked: true });
    expect(alerts).toHaveLength(0);
    expect(summary.changed).toEqual([]);
    expect(summary.written).toEqual(['d233-lockblank']);
  });

  it('creates the row of a locked IPO that has none', async () => {
    await seed({ slug: 'd233-locknorow', locked: true });
    await q(sql`DELETE FROM listing_performance WHERE ipo_id IN (SELECT id FROM ipos WHERE slug = 'd233-locknorow')`);
    // With no row the issue price comes from a single-price band.
    await q(sql`UPDATE ipos SET price_range_min = 60, price_range_max = 60 WHERE slug = 'd233-locknorow'`);
    const s = await run('d233-locknorow');
    expect(s.failed).toEqual([]);
    expect(await stored('d233-locknorow')).toMatchObject({ price: 63, open: 63, close: 59.85, high: 66, low: 59, locked: true });
    expect(alerts).toHaveLength(0);
  });

  it('keeps an admin-emptied close of a locked IPO blank', async () => {
    await seed({ slug: 'd233-lockheldclose', locked: true, held: ['listingClosePrice'], close: null });
    await run('d233-lockheldclose');
    expect(await stored('d233-lockheldclose')).toMatchObject({ price: 63, close: null, high: 66 });
  });

  it('reads the row again when the write after the release failed, with the caches already dropped', async () => {
    await seed({ slug: 'd233-retry', held: ['listingPrice', 'listingOpenPrice'], close: null });
    const dropped: string[] = [];
    const redis = createNoopRedisClient() as unknown as { del: (...keys: string[]) => Promise<number> };
    redis.del = async (...keys: string[]) => { dropped.push(...keys); return keys.length; };
    const upsert = vi.spyOn(ListingPerformanceRepository.prototype, 'upsert').mockRejectedValueOnce(new Error('write failed'));
    const first = await run('d233-retry', [fileRow()], redis);
    upsert.mockRestore();
    expect(first.failed).toHaveLength(1);
    expect(dropped).toContain('ipo:detail:d233-retry');
    await run('d233-retry');
    expect(await stored('d233-retry')).toMatchObject({ price: 63, close: 59.85, high: 66 });
  });

  it('reads a blank close again after an unlock, also on a row an admin had typed', async () => {
    await seed({ slug: 'd233-unlocked', locked: true, held: ['listingClosePrice'], close: null });
    await q(sql`UPDATE listing_performance SET data_source = 'MANUAL' WHERE ipo_id IN (SELECT id FROM ipos WHERE slug = 'd233-unlocked')`);
    await run('d233-unlocked');
    await q(sql`UPDATE ipos SET scraper_locked = false WHERE slug = 'd233-unlocked'`);
    await q(sql`UPDATE field_protection_metadata SET is_protected = false WHERE ipo_id IN (SELECT id FROM ipos WHERE slug = 'd233-unlocked')`);
    await run('d233-unlocked');
    expect(await stored('d233-unlocked')).toMatchObject({ price: 63, close: 59.85 });
  });

  it('gives no alert when the old and new price are equal and only the open was blank', async () => {
    await seed({ slug: 'd233-noopen', held: ['listingPrice'], price: 63 });
    await q(sql`UPDATE listing_performance SET listing_open_price = NULL WHERE ipo_id IN (SELECT id FROM ipos WHERE slug = 'd233-noopen')`);
    await run('d233-noopen');
    expect(await stored('d233-noopen')).toMatchObject({ price: 63, open: 63 });
    expect(alerts).toHaveLength(0);
  });

  // The whole listing job: the daily-file step, then the report step that has the day-1 close (tester case, 29 Dec).
  const report = (slug: string) => [{
    companyName: slug, slug: null, isin: 'INE1OFO01027', bseScripCode: null, nseSymbol: 'HARITIND', listingDate: DAY,
    issuePrice: 60, listingClose: 90, listingGainPct: null, currentBse: null, currentNse: null, currentGainPct: null,
  }];
  const job = async (slug: string, file: 'absent' | DailyRow[]) => {
    net.rows = report(slug);
    net.file = file;
    const result = await updateListingPerformance();
    expect(result.failures).toBe(0);
  };
  const audits = async (slug: string) =>
    q(sql`SELECT a.old_value AS old, a.new_value AS new FROM audit_logs a JOIN ipos i ON i.id = a.ipo_id WHERE i.slug = ${slug}`);
  const price = async (slug: string) => (await stored(slug))?.price ?? null;
  const blankPrice = (slug: string) =>
    q(sql`UPDATE listing_performance SET listing_price = NULL WHERE ipo_id IN (SELECT id FROM ipos WHERE slug = ${slug})`);

  it.each([
    ['locked, row with a blank price', { locked: true }],
    ['price field held blank', { held: ['listingPrice', 'listingOpenPrice'] }],
  ])('file late then there, %s: the report step writes no price', async (_n, how) => {
    net.sent.length = 0;
    await seed({ slug: 'd233-late', price: null, close: null, ...how });
    await blankPrice('d233-late');
    await job('d233-late', 'absent');
    expect(await price('d233-late')).toBeNull();
    expect(net.sent).toEqual([]);
  });

  it('file late then there, locked blank: filled from the file, no alert, no audit row', async () => {
    net.sent.length = 0;
    await seed({ slug: 'd233-late2', locked: true, price: null, close: null });
    await blankPrice('d233-late2');
    await job('d233-late2', 'absent');
    await job('d233-late2', [fileRow()]);
    expect(await stored('d233-late2')).toMatchObject({ price: 63, open: 63, close: 59.85 });
    expect(net.sent).toEqual([]);
    expect(await audits('d233-late2')).toEqual([]);
  });

  it('file late, locked IPO with no row: the report step creates none', async () => {
    await seed({ slug: 'd233-latenorow', locked: true });
    await q(sql`DELETE FROM listing_performance WHERE ipo_id IN (SELECT id FROM ipos WHERE slug = 'd233-latenorow')`);
    await job('d233-latenorow', 'absent');
    expect(await stored('d233-latenorow')).toBeUndefined();
  });

  it('does not overwrite a locked IPO stored price with the report close while the file is late', async () => {
    await seed({ slug: 'd233-oravel', locked: true, price: null, close: null });
    await q(sql`UPDATE listing_performance SET listing_price = 70 WHERE ipo_id IN (SELECT id FROM ipos WHERE slug = 'd233-oravel')`);
    await job('d233-oravel', 'absent');
    expect(await price('d233-oravel')).toBe(70);
  });

  it('leaves the report step as it was for an IPO with no lock and no hold', async () => {
    await seed({ slug: 'd233-freelate', price: null, close: null });
    await blankPrice('d233-freelate');
    await job('d233-freelate', 'absent');
    expect(await price('d233-freelate')).toBe(90);
  });

  // A row the report step wrote before this fix: a price, no open price, nothing an admin ever saved.
  it('replaces a report-step value on a locked IPO without naming an admin', async () => {
    net.sent.length = 0;
    await seed({ slug: 'd233-old', locked: true, price: null, close: null });
    await q(sql`UPDATE listing_performance SET listing_price = 970.8 WHERE ipo_id IN (SELECT id FROM ipos WHERE slug = 'd233-old')`);
    await run('d233-old');
    expect(await stored('d233-old')).toMatchObject({ price: 63, open: 63, gain: 5 });
    expect(alerts).toHaveLength(0);
    expect(await audits('d233-old')).toEqual([]);
  });

  it.each([
    ['an admin field record', sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence)
        SELECT id, 'listing_performance', 'listingPrice', 'ADMIN'::scraper_source, 100 FROM ipos WHERE slug = 'd233-typed'`],
    ['a hand-entered row', sql`UPDATE listing_performance SET data_source = 'MANUAL' WHERE ipo_id IN (SELECT id FROM ipos WHERE slug = 'd233-typed')`],
  ])('still alerts when %s shows an admin typed the price of a locked IPO', async (_n, mark) => {
    await seed({ slug: 'd233-typed', locked: true, price: null, close: null });
    await q(sql`UPDATE listing_performance SET listing_price = 70 WHERE ipo_id IN (SELECT id FROM ipos WHERE slug = 'd233-typed')`);
    await q(mark);
    await run('d233-typed');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].body).toContain('70');
  });

  it.each([
    ['a held price', { held: ['listingPrice', 'listingOpenPrice'] }],
    ['a locked IPO', { locked: true }],
  ])('marks %s that equals the file as confirmed, so it is not rewritten', async (_n, how) => {
    await seed({ slug: 'd233-same', price: 63, ...how });
    await run('d233-same');
    expect(selectListingDayCandidates(await loadListingDayRows(), '2026-12-28', 45).map((r) => r.slug)).not.toContain('d233-same');
    expect(await stored('d233-same')).toMatchObject({ price: 63, open: 63 });
    expect(alerts).toHaveLength(0);
    expect(await audits('d233-same')).toEqual([]);
    const holds = await q(sql`SELECT 1 FROM field_protection_metadata p JOIN ipos i ON i.id = p.ipo_id WHERE i.slug = 'd233-same' AND p.is_protected`);
    expect(holds).toHaveLength('held' in how ? 2 : 0);
    // An admin who then saves another price is read again.
    await q(sql`UPDATE listing_performance SET listing_price = 80, listing_open_price = 80 WHERE ipo_id IN (SELECT id FROM ipos WHERE slug = 'd233-same')`);
    expect(selectListingDayCandidates(await loadListingDayRows(), '2026-12-28', 45).map((r) => r.slug)).toContain('d233-same');
  });

  // The usual order: the daily file wrote the price first, then an admin saved. The record keeps the file's tool.
  it.each([
    ['the same price', 63, ['NSE'], false],
    ['another price, no exchange stored', 70, null, true],
  ])('reads an admin save made after the file: %s', async (_n, typed, exchanges, replaced) => {
    await seed({ slug: 'd233-after', price: typed, held: ['listingPrice', 'listingOpenPrice'] });
    if (!exchanges) await q(sql`UPDATE ipos SET listing_exchanges = NULL WHERE slug = 'd233-after'`);
    await q(sql`UPDATE field_sources SET data_lineage = '{"tool":"listing-day-price"}'::jsonb
      WHERE field_name = 'listingPrice' AND ipo_id IN (SELECT id FROM ipos WHERE slug = 'd233-after')`);
    await run('d233-after');
    expect(await stored('d233-after')).toMatchObject({ price: 63, open: 63 });
    expect(alerts).toHaveLength(replaced ? 1 : 0);
    expect(selectListingDayCandidates(await loadListingDayRows(), '2026-12-28', 45).map((r) => r.slug)).not.toContain('d233-after');
  });

  it('works the gain again, held or not, when a report-step value on a locked IPO is filled over', async () => {
    await seed({ slug: 'd233-gain', locked: true, held: ['listingGainPercent'], price: null, close: null });
    await q(sql`DELETE FROM field_sources WHERE ipo_id IN (SELECT id FROM ipos WHERE slug = 'd233-gain')`);
    await q(sql`UPDATE listing_performance SET listing_price = 90, listing_gain_percent = 9 WHERE ipo_id IN (SELECT id FROM ipos WHERE slug = 'd233-gain')`);
    await run('d233-gain');
    expect(await stored('d233-gain')).toMatchObject({ price: 63, gain: 5 });
  });

  it('works the gain again when only the gain is held and the file writes the price', async () => {
    await seed({ slug: 'd233-gain-only', held: ['listingGainPercent'], price: null, close: null });
    await q(sql`DELETE FROM field_sources WHERE ipo_id IN (SELECT id FROM ipos WHERE slug = 'd233-gain-only')`);
    await q(sql`UPDATE listing_performance SET listing_price = 90, listing_gain_percent = 9 WHERE ipo_id IN (SELECT id FROM ipos WHERE slug = 'd233-gain-only')`);
    await run('d233-gain-only');
    expect(await stored('d233-gain-only')).toMatchObject({ price: 63, open: 63, gain: 5 });
  });
});
