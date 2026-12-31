import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runPriceBandPass } from '../../src/services/price-band-pass';
import type { ExchangeBand } from '../../src/services/exchange-band-reader';

/**
 * OD-218 on real Postgres (ipodhan_test): an exchange-owned band end the Chittorgarh page disputes is put back to the
 * owning exchange; only that exchange's own statement writes, with that exchange as the source.
 * Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/price-band-exchange-recheck.integration.test.ts
 */
const TODAY = '2026-12-14';
// slug -> [page id, stored max, owner of the max, what the owning exchange states now]
const FX: Record<string, [string, number, 'NSE' | 'BSE', ExchangeBand]> = {
  'od218-runwal': ['958501', 302, 'NSE', { status: 'read', exchange: 'NSE', min: 290, max: 305 }],
  'od218-bse': ['958502', 300, 'BSE', { status: 'read', exchange: 'BSE', min: 290, max: 305 }],
  'od218-confirms': ['958503', 302, 'NSE', { status: 'read', exchange: 'NSE', min: 290, max: 302 }],
  'od218-three': ['958504', 302, 'NSE', { status: 'read', exchange: 'NSE', min: 290, max: 300 }],
  'od218-down': ['958505', 302, 'NSE', { status: 'unavailable', cause: 'NSE read failed: HTTP 403' }],
};
const pageFor = (id: string) => `<html><a>Price Band</a><td>Rs 290 to Rs 305 per share</td><!-- ${id} --></html>`;
const REPORT = Object.values(FX).map(([id]) => ({ Company: `<a href="https://www.chittorgarh.com/ipo/x-ipo/${id}/">X IPO</a>`, 'Issue Price (Rs.)': '305' }));
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'od218-%'`);
const caps = async () => Object.fromEntries((await q(sql`SELECT slug, price_range_max AS hi FROM ipos WHERE slug LIKE 'od218-%'`)).map((r) => [r.slug, r.hi]));
const asked: string[] = [];
const run = (over = {}) => runPriceBandPass({
  db: db as never, redis: null, records: REPORT, apply: true, today: TODAY, caller: 'test', includeListed: false, pageGapMs: 0, skipSlugs: new Set<string>(),
  pageIsOwn: async () => true,
  fetchDetailHtml: async (url: string) => pageFor(/\/(\d+)\/?$/.exec(url)![1]),
  readExchange: async (row: { slug: string }, exchange: string) => { asked.push(`${row.slug}:${exchange}`); return FX[row.slug][3]; }, ...over,
});

describe.skipIf(!process.env.DATABASE_URL)('OD-218 exchange re-check on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    for (const [slug, [pageId, hi, owner]] of Object.entries(FX)) {
      const rows = await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, price_range_min, price_range_max, verifier_url)
        VALUES (${slug}, ${slug}, 'CLOSED'::ipo_status, 'IPO', 290, ${hi}, ${`https://www.chittorgarh.com/ipo/x-ipo/${pageId}/`}) RETURNING id`);
      await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence, previous_value, previous_source)
        VALUES (${rows[0].id}, 'ipos', 'priceRangeMin', ${owner}::scraper_source, 90, NULL, NULL)`);
      await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence, previous_value, previous_source)
        VALUES (${rows[0].id}, 'ipos', 'priceRangeMax', ${owner}::scraper_source, 90, '305', 'BSE')`);
    }
  });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('requirement 4.3: three refused bands in a row do not stop the reads; the next IPO is asked and its right band decided', async () => {
    const order: string[] = [];
    const decided: Record<string, number | null> = {};
    await run({
      apply: false,
      readExchange: async (row: { slug: string }) => {
        order.push(row.slug);
        return order.length <= 3
          ? { status: 'unavailable', cause: 'BSE price band 305.00-290.00 BAND_MAX_BELOW_MIN', answered: true }
          : { status: 'read', exchange: FX[row.slug][2], min: 290, max: 305 };
      },
      onDecision: (row: { slug: string }, d: { field: string; verdict: string; reference: number | null }) => {
        if (d.field === 'priceRangeMax' && d.verdict === 'WRITE') decided[row.slug] = d.reference;
      },
    });
    expect(order.length).toBeGreaterThanOrEqual(4);
    expect(decided[order[3]]).toBe(305);
  });

  it('dry run asks the exchanges but writes nothing', async () => {
    const r = await run({ apply: false });
    expect(r.written).toBe(0);
    expect(r.exchangeReads).toBe(5);
    expect((await caps())['od218-runwal']).toBe(302);
  });

  it('the exchange that now states the page figure corrects its own end, with that exchange as the source and the read in the lineage', async () => {
    const r = await run();
    expect(r.writtenSlugs.sort()).toEqual(['od218-bse', 'od218-runwal']);
    const c = await caps();
    expect(c).toMatchObject({ 'od218-runwal': 305, 'od218-bse': 305, 'od218-confirms': 302, 'od218-three': 302, 'od218-down': 302 });
    const [nse] = await q(sql`SELECT fs.source::text AS source, fs.previous_value AS prev, fs.data_lineage AS lin FROM field_sources fs JOIN ipos i ON i.id = fs.ipo_id WHERE i.slug = 'od218-runwal' AND fs.field_name = 'priceRangeMax'`);
    expect(nse.source).toBe('NSE');
    expect(Number(nse.prev)).toBe(302);
    expect(nse.lin).toMatchObject({ od: 'OD-218', method: 'EXCHANGE_RECHECK', exchange: 'NSE', replacedValue: 302 });
    const [bse] = await q(sql`SELECT fs.source::text AS source FROM field_sources fs JOIN ipos i ON i.id = fs.ipo_id WHERE i.slug = 'od218-bse' AND fs.field_name = 'priceRangeMax'`);
    expect(bse.source).toBe('BSE');
  });

  it('the disagreements stay as review verdicts and nothing is written for them; a failed read keeps the figure', async () => {
    const lines: string[] = [];
    const r = await run({ onDecision: (row: { slug: string }, d: { verdict: string }) => lines.push(`${row.slug}:${d.verdict}`) });
    expect(r.written).toBe(0);
    expect(lines).toContain('od218-confirms:REVIEW_EXCHANGE_CONFIRMS_STORED');
    expect(lines).toContain('od218-three:REVIEW_THREE_FIGURES');
    expect(lines).toContain('od218-down:KEEP_EXCHANGE');
    // a corrected row is no longer a candidate (the final price now sits inside its band), so it is not read again
    expect(lines.some((l) => l.startsWith('od218-runwal:') && l !== 'od218-runwal:NOT_A_CANDIDATE')).toBe(false);
  });

  it('without an exchange reader, an exchange-owned end the page disputes is kept (as before)', async () => {
    const r = await run({ readExchange: undefined });
    expect(r.written).toBe(0);
    expect((await caps())['od218-confirms']).toBe(302);
  });

  it('E-band-xchg-3: answers that made no request (noKey) spend no read and add no failure, so later rows are still asked', async () => {
    const answers = new Map<string, ExchangeBand>();
    const order: string[] = [];
    const noKey = (cause: string): ExchangeBand => ({ status: 'unavailable', cause, noKey: true });
    const r = await run({
      apply: false,
      readExchange: async (row: { slug: string }) => {
        order.push(row.slug);
        // the first rows answer "2 ACTIVE NSE keys" / "not an EQ/SME issue" (no request); the last one is a real answer
        const a = answers.get(row.slug) ?? (order.length < 3 ? noKey('2 ACTIVE NSE keys') : FX[row.slug][3]);
        answers.set(row.slug, a);
        return a;
      },
    });
    // three no-request answers did not trip the 3-failure stop: every candidate was asked, and only real reads counted
    expect(order.length).toBeGreaterThanOrEqual(3);
    expect(r.exchangeReads).toBe(order.length - 2);
  });

  it('OD-225: an exchange with no usable key cannot be asked, and the list price sits above the stored cap: the page cap is written with the OD-225 lineage', async () => {
    const slug = 'od218-nokey';
    const rows = await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, price_range_min, price_range_max, verifier_url)
      VALUES (${slug}, ${slug}, 'CLOSED'::ipo_status, 'IPO', 290, 302, 'https://www.chittorgarh.com/ipo/x-ipo/958506/') RETURNING id`);
    await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence, previous_value, previous_source)
      VALUES (${rows[0].id}, 'ipos', 'priceRangeMax', 'NSE'::scraper_source, 90, '305', 'BSE')`);
    const records = [...REPORT, { Company: '<a href="https://www.chittorgarh.com/ipo/x-ipo/958506/">X IPO</a>', 'Issue Price (Rs.)': '305' }];
    const noKey = { status: 'unavailable', cause: 'no ACTIVE NSE_ISSUE key', noKey: true } as ExchangeBand;
    const r = await run({ records, readExchange: async (row: { slug: string }) => (row.slug === slug ? noKey : FX[row.slug][3]) });
    expect(r.writtenSlugs).toContain(slug);
    expect((await caps())[slug]).toBe(305);
    const [lin] = await q(sql`SELECT fs.data_lineage AS lin FROM field_sources fs JOIN ipos i ON i.id = fs.ipo_id WHERE i.slug = ${slug} AND fs.field_name = 'priceRangeMax'`);
    expect(lin.lin).toMatchObject({ rule: 'OD-225', replacedValue: 302, listPrice: 305 });
    await q(sql`DELETE FROM ipos WHERE slug = ${slug}`);
  });

  it('never asks more than the per-run cap of exchanges', async () => {
    asked.length = 0;
    await run({ apply: false });
    expect(asked.length).toBeLessThanOrEqual(20);
  });
});
