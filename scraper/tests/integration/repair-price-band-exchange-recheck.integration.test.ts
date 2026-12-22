import { judgedLinks, testIsin } from './helpers/judged-link.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * OD-218 on real Postgres (ipodhan_test), driving the REAL repair tool as a process: a LISTED row of any age whose
 * exchange-owned band end the page disputes is corrected by the owning exchange's own statement (--exchange-file stands
 * in for the live NSE/BSE reads), with that exchange as the source and the OD-218 lineage; the in-lock re-decision uses
 * the same read. Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/repair-price-band-exchange-recheck.integration.test.ts
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRAPER = path.resolve(HERE, '..', '..');
const PAGE = path.join(HERE, '..', 'fixtures', 'chittorgarh', 'price-band', 'admach-systems-ltd.html'); // Price Band 227 to 239
const FX: Record<string, { pageId: string; owner: 'NSE' | 'BSE' }> = {
  'od218t-nse': { pageId: '948601', owner: 'NSE' },
  'od218t-bse-confirms': { pageId: '948602', owner: 'BSE' },
  'od218t-nse-unread': { pageId: '948603', owner: 'NSE' },
  'od218t-nokey': { pageId: '948604', owner: 'NSE' }, // OD-225: no usable exchange key, list price above the stored cap
};
const EXCHANGE = { 'od218t-nse': { NSE: { min: 227, max: 239 } }, 'od218t-bse-confirms': { BSE: { min: 227, max: 235 } }, 'od218t-nokey': { NSE: { noKey: true } } };
const REPORT = [
  ...Object.entries(FX).map(([slug, f]) => ({ Company: `<a href="https://www.chittorgarh.com/ipo/x-ipo/${f.pageId}/">${slug}</a>`, '~isin': testIsin(slug), 'Issue Price (Rs.)': '239.00' })),
  ...Array.from({ length: 60 }, (_, i) => ({ Company: `<a href="https://www.chittorgarh.com/ipo/pad-${i}-ipo/${991000 + i}/">od218t filler ${i}</a>`, 'Issue Price (Rs.)': '10.00' })),
];
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const ids: string[] = [];
let tmp = '';
const run = (args: string[]) => {
  const r = spawnSync('npx', ['tsx', 'scripts/repair-price-band-from-chittorgarh-detail.ts', '--report-file', path.join(tmp, 'report.json'), '--pages-dir', path.join(tmp, 'pages'),
    '--exchange-file', path.join(tmp, 'exchange.json'), '--ipo', ids.join(','), ...args], { cwd: SCRAPER, env: { ...process.env, REDIS_URL: '' }, encoding: 'utf8', timeout: 120_000 });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
};
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'od218t-%'`);
const snap = async () => Object.fromEntries((await q(sql`SELECT i.slug, i.price_range_max AS max, (SELECT fs.source::text || ':' || coalesce(fs.data_lineage->>'od', '-') FROM field_sources fs WHERE fs.ipo_id = i.id AND fs.field_name = 'priceRangeMax') AS prov FROM ipos i WHERE i.slug LIKE 'od218t-%'`)).map((r) => [r.slug, r]));

describe.skipIf(!process.env.DATABASE_URL)('repair tool, OD-218 exchange re-check, on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'od218t-'));
    fs.mkdirSync(path.join(tmp, 'pages'));
    for (const [slug, f] of Object.entries(FX)) {
      const rows = await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, open_date, close_date, listing_date, face_value, price_range_min, price_range_max, verifier_url)
        VALUES (${slug}, ${slug}, 'LISTED', 'IPO', '2026-08-19'::date, '2026-08-21'::date, '2026-08-27'::date, 10, 227, 235, ${`https://www.chittorgarh.com/ipo/x-ipo/${f.pageId}/`}) RETURNING id`);
      await q(sql`INSERT INTO ipo_details (ipo_id, issue_type, data_source) VALUES (${rows[0].id}, 'BOOK_BUILDING'::issue_type, 'DRHP')`);
      for (const field of ['priceRangeMin', 'priceRangeMax']) {
        await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence) VALUES (${rows[0].id}, 'ipos', ${field}, ${f.owner}::scraper_source, 90)`);
      }
      fs.copyFileSync(PAGE, path.join(tmp, 'pages', `${f.pageId}.html`));
      ids.push(rows[0].id);
    }
    await judgedLinks((raw) => q(sql.raw(raw)), 'od218t-');
    fs.writeFileSync(path.join(tmp, 'report.json'), JSON.stringify(REPORT));
    fs.writeFileSync(path.join(tmp, 'exchange.json'), JSON.stringify(EXCHANGE));
  });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('dry run shows the exchange reads and the WRITE, and writes nothing', async () => {
    const before = await snap();
    const r = run([]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('EXCHANGE_READ           od218t-nse NSE: min 227 max 239');
    expect(r.out).toMatch(/WRITE\s+od218t-nse \[LISTED\] priceRangeMax stored 235 \(NSE\) page 239/);
    expect(r.out).toContain('REVIEW_EXCHANGE_CONFIRMS_STORED od218t-bse-confirms');
    expect(r.out).toMatch(/KEEP_EXCHANGE\s+od218t-nse-unread \[LISTED\] priceRangeMax/);
    expect(await snap()).toEqual(before);
  });

  it('apply: the exchange corrects its own end (source NSE, OD-218 lineage), the others are untouched, a second run writes nothing', async () => {
    const r = run(['--apply', '--expect-db', 'ipodhan_test']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('IPOs written 2;');
    const a = await snap();
    expect(a['od218t-nse']).toMatchObject({ max: 239, prov: 'NSE:OD-218' });
    expect(a['od218t-nokey']).toMatchObject({ max: 239, prov: 'CHITTORGARH:OD-184' });
    const [lin] = await q(sql`SELECT fs.data_lineage AS lin FROM field_sources fs JOIN ipos i ON i.id = fs.ipo_id WHERE i.slug = 'od218t-nokey' AND fs.field_name = 'priceRangeMax'`);
    expect(lin.lin).toMatchObject({ rule: 'OD-225', replacedValue: 235, listPrice: 239 });
    expect(a['od218t-bse-confirms']).toMatchObject({ max: 235 });
    expect(a['od218t-nse-unread']).toMatchObject({ max: 235 });
    const again = run(['--apply', '--expect-db', 'ipodhan_test']);
    expect(again.out).toContain('IPOs written 0;');
    expect(await snap()).toEqual(a);
  });
});
