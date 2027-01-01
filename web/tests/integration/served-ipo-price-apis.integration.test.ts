/**
 * Requirements 10.7 / 10.8: every public answer that carries a current price serves what the pages serve,
 * never the stored `ipos.current_price` (the price job writes it without a split or age check).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { like } from 'drizzle-orm';
import * as schema from '@ipodhan/shared/db/schema';
import { configureUtcTimestampParsing } from '@ipodhan/shared/db';
import { getRedisClient } from '@/lib/cache/redis-client';

const PREFIX = 'Quoteapi Fixture';
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

interface Case { key: string; listedDaysAgo: number; readDaysAgo: number; exDate?: Date; price: string | null; gain: string | null; isLast?: boolean }
const CASES: Case[] = [
  { key: 'normal', listedDaysAgo: 40, readDaysAgo: 0.01, price: '114.13', gain: '14.13' },
  { key: 'split', listedDaysAgo: 40, readDaysAgo: 0.01, exDate: ago(1), price: null, gain: null },
  { key: 'bonus', listedDaysAgo: 60, readDaysAgo: 0.01, exDate: ago(10), price: null, gain: null },
  { key: 'stale', listedDaysAgo: 40, readDaysAgo: 8, price: null, gain: null },
  { key: 'old', listedDaysAgo: 200, readDaysAgo: 111, price: '114.13', gain: null, isLast: true },
  { key: 'stopped', listedDaysAgo: 200, readDaysAgo: 150, price: null, gain: null },
];

let pool: Pool;
let db: ReturnType<typeof drizzle>;

async function cleanup() {
  await db.delete(schema.ipos).where(like(schema.ipos.companyName, `${PREFIX}%`));
  await getRedisClient().flushdb();
}

beforeAll(async () => {
  configureUtcTimestampParsing();
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, options: '-c timezone=UTC' });
  db = drizzle(pool, { schema });
  await cleanup();
  for (const c of CASES) {
    const readAt = ago(c.readDaysAgo);
    const [row] = await db.insert(schema.ipos).values({
      companyName: `${PREFIX} ${c.key}`, slug: `quoteapi-fixture-${c.key}`, status: 'LISTED', segment: 'MAINBOARD',
      offeringType: 'IPO', listingDate: isoDay(ago(c.listedDaysAgo)), openDate: isoDay(ago(c.listedDaysAgo + 8)),
      closeDate: isoDay(ago(c.listedDaysAgo + 6)), listingExchanges: ['NSE'],
      currentPrice: '114.13', currentPriceUpdatedAt: readAt, currentGainPercentage: '14.13', currentGainAmount: '14.13',
    } as never).returning({ id: schema.ipos.id });
    await db.insert(schema.listingPerformance).values({
      ipoId: row.id, listingPrice: 120, issuePrice: 100, listingOpenPrice: '120', dataSource: 'SCRAPER',
      currentPrice: 114.13, currentPriceNse: 114.13, currentPriceNseAsOf: readAt, currentGainPercent: '14.13',
      shareActionExDate: c.exDate ? isoDay(c.exDate) : null,
    } as never);
  }
});
afterAll(async () => { await cleanup(); await pool.end(); });

type Row = Record<string, unknown> & { slug: string };
const get = (path: string) => new NextRequest(`http://localhost${path}`);
const Q = encodeURIComponent(PREFIX);

const ROUTES: Array<[string, () => Promise<Row[]>]> = [
  ['/api/ipos', async () => {
    const { GET } = await import('@/app/api/ipos/route');
    return (await (await GET(get(`/api/ipos?search=${Q}&limit=100`))).json()).data;
  }],
  ['/api/ipos/[slug]', async () => {
    const { GET } = await import('@/app/api/ipos/[slug]/route');
    return Promise.all(CASES.map(async (c) => {
      const slug = `quoteapi-fixture-${c.key}`;
      const res = await GET(get(`/api/ipos/${slug}`), { params: Promise.resolve({ slug }) });
      return (await res.json()).ipo;
    }));
  }],
  ['/api/ipos/history', async () => {
    const { GET } = await import('@/app/api/ipos/history/route');
    return (await (await GET(get(`/api/ipos/history?search=${Q}&limit=100`))).json()).data;
  }],
  ['/api/performance/mainboard', async () => {
    const { GET } = await import('@/app/api/performance/mainboard/route');
    return (await (await GET(get('/api/performance/mainboard?limit=100'))).json()).data;
  }],
  ['/api/search', async () => {
    const { GET } = await import('@/app/api/search/route');
    return (await (await GET(get(`/api/search?q=${Q}&limit=20`))).json()).data;
  }],
  ['/api/calendar/[category]', async () => {
    const { GET } = await import('@/app/api/calendar/[category]/route');
    const res = await GET(get('/api/calendar/MAINBOARD'), { params: Promise.resolve({ category: 'MAINBOARD' }) });
    return (await res.json()).ipos;
  }],
];

describe.each(ROUTES)('%s', (_name, read) => {
  let rows: Row[] = [];
  beforeAll(async () => { rows = await read(); });

  it.each(CASES)('$key', (c) => {
    const row = rows.find((r) => r.slug === `quoteapi-fixture-${c.key}`);
    expect(row, 'fixture row served').toBeDefined();
    expect(row!.currentPrice).toBe(c.price);
    expect(row!.currentGainPercentage).toBe(c.gain);
    expect(row!.currentGainAmount).toBeNull();
    expect(row!.currentPriceUpdatedAt === null).toBe(c.price === null);
    expect(row!.currentPriceDelayMinutes).toBe(c.price === null || c.isLast ? null : 15);
    expect(row!.currentPriceIsLast).toBe(c.isLast === true);
    expect(row!.currentPriceIsHeld).toBe(false);
  });
});
