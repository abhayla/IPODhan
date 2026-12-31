import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runPriceBandPass } from '../../src/services/price-band-pass';

/**
 * OD-184 / OD-187 on real Postgres (ipodhan_test): the daily price band pass, in process, detail pages served from memory.
 * Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/price-band-pass.integration.test.ts
 */
const TODAY = '2026-12-13';
const TOOL = { tool: 'repair-price-band-from-chittorgarh-detail' };
// slug -> [page id, status, listing date, stored min, stored max, source, lineage]
type Fx = [string, string, string | null, number | null, number | null, string | null, object | null];
const FIXTURES: Record<string, Fx> = {
  'od184-blank': ['958401', 'CLOSED', null, null, null, null, null],
  'od184-own': ['958402', 'CLOSED', null, 100, 100, 'CHITTORGARH', null],
  'od184-again': ['958403', 'CLOSED', null, 90, 95, 'CHITTORGARH', TOOL],
  'od184-exchange': ['958404', 'CLOSED', null, 100, 104, 'NSE', null],
  // OD-197: a band an exchange left as one price is restored from the page band.
  'od184-exchange-one-price': ['958407', 'CLOSED', null, 100, 100, 'NSE', null],
  'od184-listed-new': ['958405', 'LISTED', '2026-12-01', 100, 100, 'CHITTORGARH', null],
  'od184-listed-old': ['958406', 'LISTED', '2026-10-01', 100, 100, 'CHITTORGARH', null],
};
const pageFor = (id: string) => `<html><a>Price Band</a><td>Rs 100 to Rs 105 per share</td><!-- ${id} --></html>`;
const REPORT = Object.values(FIXTURES).map(([id]) => ({ Company: `<a href="https://www.chittorgarh.com/ipo/x-ipo/${id}/">X IPO</a>`, 'Issue Price (Rs.)': '105' }));
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const band = async () => Object.fromEntries((await q(sql`SELECT slug, price_range_min AS lo, price_range_max AS hi FROM ipos WHERE slug LIKE 'od184-%'`)).map((r) => [r.slug, [r.lo, r.hi]]));
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'od184-%'`);
const fetched: string[] = [];
const run = (over = {}) => runPriceBandPass({
  db: db as never, redis: null, records: REPORT, apply: true, today: TODAY, caller: 'test', includeListed: false, pageGapMs: 0, skipSlugs: new Set<string>(), pageIsOwn: async () => true,
  fetchDetailHtml: async (url: string) => { fetched.push(url); return pageFor(/\/(\d+)\/?$/.exec(url)![1]); }, ...over,
});

describe.skipIf(!process.env.DATABASE_URL)('daily price band pass (OD-187) on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    for (const [slug, [pageId, status, listing, lo, hi, source, lineage]] of Object.entries(FIXTURES)) {
      const rows = await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, price_range_min, price_range_max, listing_date, verifier_url)
        VALUES (${slug}, ${slug}, ${status}::ipo_status, 'IPO', ${lo}, ${hi}, ${listing}::date, ${`https://www.chittorgarh.com/ipo/x-ipo/${pageId}/`}) RETURNING id`);
      if (source) {
        for (const f of ['priceRangeMin', 'priceRangeMax']) {
          await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence, data_lineage)
            VALUES (${rows[0].id}, 'ipos', ${f}, ${source}::scraper_source, 100, ${lineage ? JSON.stringify(lineage) : null}::jsonb)`);
        }
      }
    }
  });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('E1674: a row in the unsafe-link set is not read or written; a missing set throws', async () => {
    fetched.length = 0;
    const r = await run({ skipSlugs: new Set(Object.keys(FIXTURES)) });
    expect(r.written).toBe(0);
    expect(fetched).toEqual([]);
    expect((await band())['od184-own']).toEqual([100, 100]);
    await expect(run({ skipSlugs: undefined })).rejects.toThrow(/skipSlugs is required/);
  });

  it('2A.5: a page the judge refuses gives no band and is not counted as a failed read', async () => {
    fetched.length = 0;
    const r = await run({ pageIsOwn: async () => false });
    expect(r).toMatchObject({ written: 0, fetchFailed: 0, fetchAborted: false });
    expect(r.counts.PAGE_NOT_OWN).toBe(fetched.length);
    expect(fetched.length).toBeGreaterThan(0);
    expect((await band())['od184-blank']).toEqual([null, null]);
  });

  it('dry run writes nothing', async () => {
    const r = await run({ apply: false });
    expect(r.written).toBe(0);
    expect((await band())['od184-own']).toEqual([100, 100]);
  });

  it('stops reading after three failed page reads in a row, writes nothing and counts the rest as unread', async () => {
    const r = await run({ apply: true, fetchDetailHtml: async () => { throw new Error('HTTP 403'); } });
    expect(r).toMatchObject({ written: 0, fetchFailed: 3, fetchAborted: true, unreadCandidates: 2, pagesRead: 3 });
    expect((await band())['od184-blank']).toEqual([null, null]);
  });

  it('fills a blank, replaces Chittorgarh own figures again on a later day, keeps an exchange band, restores an exchange one-price band (OD-197)', async () => {
    const r = await run();
    expect(r.writtenSlugs.sort()).toEqual(['od184-again', 'od184-blank', 'od184-exchange-one-price', 'od184-own']);
    const b = await band();
    expect(b['od184-blank']).toEqual([100, 105]);
    expect(b['od184-own']).toEqual([100, 105]);
    expect(b['od184-again']).toEqual([100, 105]);
    expect(b['od184-exchange']).toEqual([100, 104]);
    expect(b['od184-exchange-one-price']).toEqual([100, 105]);
    for (const kept of ['od184-listed-new', 'od184-listed-old']) expect(b[kept]).toEqual([100, 100]);
    const prov = await q(sql`SELECT fs.source::text AS source, fs.previous_value AS prev FROM field_sources fs JOIN ipos i ON i.id = fs.ipo_id WHERE i.slug = 'od184-own' AND fs.field_name = 'priceRangeMax'`);
    expect(prov[0].source).toBe('CHITTORGARH');
    expect(Number(prov[0].prev)).toBe(100);
  });

  it('with the listed flag, a row listed under 30 days ago is corrected and an older one is not', async () => {
    const r = await run({ includeListed: true });
    expect(r.writtenSlugs).toEqual(['od184-listed-new']);
    expect((await band())['od184-listed-old']).toEqual([100, 100]);
  });

  it('a second run changes nothing and reads no page for a row that agrees with the list', async () => {
    fetched.length = 0;
    expect((await run({ includeListed: true })).written).toBe(0);
    expect(fetched.some((u) => u.includes('958402'))).toBe(false);
  });
});
