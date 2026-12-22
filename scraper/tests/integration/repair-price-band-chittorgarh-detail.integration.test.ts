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
 * OD-184 on real Postgres (ipodhan_test), driving the REAL tool as a process with saved list rows
 * and saved real detail pages (--report-file + --pages-dir: no network), scoped to this file's rows.
 * Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/repair-price-band-chittorgarh-detail.integration.test.ts
 */
const DATABASE_URL = process.env.DATABASE_URL;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRAPER = path.resolve(HERE, '..', '..');
const PAGES = path.join(HERE, '..', 'fixtures', 'chittorgarh', 'price-band');
const BAND_PAGE = 'admach-systems-ltd'; // real page: Price Band 227 to 239
const FIXED_PAGE = 'ajwa-projects-ltd'; // real page: Issue Price 203 per share, no band row

interface Fx { pageId: string; min: number | null; max: number | null; source: string | null; issueType: string; list: string; page: string | null }
const FIXTURES: Record<string, Fx> = {
  'od184-collapsed': { pageId: '948401', min: 227, max: 227, source: 'CHITTORGARH', issueType: 'BOOK_BUILDING', list: '239.00', page: BAND_PAGE },
  'od184-fixed': { pageId: '948402', min: null, max: null, source: null, issueType: 'FIXED_PRICE', list: '203.00', page: FIXED_PAGE },
  'od184-single-bb': { pageId: '948403', min: null, max: null, source: null, issueType: 'BOOK_BUILDING', list: '203.00', page: FIXED_PAGE },
  'od184-exchange': { pageId: '948404', min: 227, max: 235, source: 'BSE', issueType: 'BOOK_BUILDING', list: '239.00', page: BAND_PAGE },
  'od184-held': { pageId: '948405', min: 227, max: 227, source: 'CHITTORGARH', issueType: 'BOOK_BUILDING', list: '239.00', page: BAND_PAGE },
  'od184-locked': { pageId: '948406', min: null, max: null, source: null, issueType: 'FIXED_PRICE', list: '203.00', page: FIXED_PAGE },
  // OD-197: a book-built band an exchange left as one price is restored from the page band.
  'od184-exchange-one-price': { pageId: '948412', min: 227, max: 227, source: 'BSE', issueType: 'BOOK_BUILDING', list: '239.00', page: BAND_PAGE },
  // Labelled CHITTORGARH, but BSE stated the same cap while the issue was live.
  'od184-confirmed': { pageId: '948407', min: 227, max: 235, source: 'CHITTORGARH', issueType: 'BOOK_BUILDING', list: '239.00', page: BAND_PAGE },
  // Labelled CHITTORGARH, but the IPO's own document stated the same cap (witness code DOC).
  'od184-document': { pageId: '948410', min: 227, max: 235, source: 'CHITTORGARH', issueType: 'BOOK_BUILDING', list: '239.00', page: BAND_PAGE },
  // A blank cap an admin owns (ADMIN provenance row, no protection row).
  'od184-admin-blank': { pageId: '948411', min: 203, max: null, source: 'ADMIN', issueType: 'FIXED_PRICE', list: '203.00', page: FIXED_PAGE },
  'od184-no-page': { pageId: '948408', min: null, max: null, source: null, issueType: 'FIXED_PRICE', list: '203.00', page: null },
  'od184-agrees': { pageId: '948409', min: 227, max: 239, source: 'CHITTORGARH', issueType: 'BOOK_BUILDING', list: '239.00', page: null },
};
// E1674/E1675: the list names each page after the stored row and is padded past the hand tool's short-read floor.
const REPORT = [
  ...Object.entries(FIXTURES).map(([slug, f]) => ({
    Company: `<a href="https://www.chittorgarh.com/ipo/x-ipo/${f.pageId}/">${slug}</a>`,
    '~isin': testIsin(slug),
    'Issue Price (Rs.)': f.list,
  })),
  ...Array.from({ length: 60 }, (_, i) => ({ Company: `<a href="https://www.chittorgarh.com/ipo/pad-${i}-ipo/${990000 + i}/">od184 filler ${i}</a>`, 'Issue Price (Rs.)': '10.00' })),
];

let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const ids: string[] = [];
let reportFile = '';
let pagesDir = '';

function run(args: string[]) {
  const r = spawnSync('npx', ['tsx', 'scripts/repair-price-band-from-chittorgarh-detail.ts', '--report-file', reportFile, '--pages-dir', pagesDir, '--ipo', ids.join(','), ...args], {
    cwd: SCRAPER,
    env: { ...process.env, REDIS_URL: '' },
    encoding: 'utf8',
    shell: process.platform === 'win32',
    timeout: 120_000,
  });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

async function snapshot() {
  const rows = await q(sql`SELECT i.slug, i.price_range_min AS min, i.price_range_max AS max, i.status::text AS status,
      (SELECT string_agg(fs.field_name || ':' || fs.source::text || ':' || coalesce(fs.previous_source::text, '-') || ':' || coalesce(fs.previous_value, '-'), ',' ORDER BY fs.field_name)
         FROM field_sources fs WHERE fs.ipo_id = i.id AND fs.table_name = 'ipos' AND fs.field_name IN ('priceRangeMin', 'priceRangeMax')) AS prov
    FROM ipos i WHERE i.slug LIKE 'od184-%'`);
  return Object.fromEntries(rows.map((r) => [r.slug, r]));
}
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'od184-%'`);

describe.skipIf(!DATABASE_URL)('repair-price-band-from-chittorgarh-detail (OD-184) on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'od184-'));
    pagesDir = path.join(tmp, 'pages');
    fs.mkdirSync(pagesDir);
    for (const [slug, f] of Object.entries(FIXTURES)) {
      const rows = await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, open_date, close_date, face_value, price_range_min, price_range_max, verifier_url)
        VALUES (${slug}, ${slug}, 'LISTED', 'IPO', '2026-08-19'::date, '2026-08-21'::date, 10, ${f.min}, ${f.max}, ${`https://www.chittorgarh.com/ipo/x-ipo/${f.pageId}/`}) RETURNING id`);
      const id = rows[0].id;
      await q(sql`INSERT INTO ipo_details (ipo_id, issue_type, data_source) VALUES (${id}, ${f.issueType}::issue_type, 'DRHP')`);
      if (f.source) {
        for (const field of ['priceRangeMin', 'priceRangeMax']) {
          await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence) VALUES (${id}, 'ipos', ${field}, ${f.source}::scraper_source, 100)`);
        }
      }
      if (slug === 'od184-held') await q(sql`INSERT INTO field_protection_metadata (table_name, field_name, ipo_id, is_protected) VALUES ('ipos', 'priceRangeMax', ${id}, true)`);
      if (slug === 'od184-locked') await q(sql`UPDATE ipos SET scraper_locked = true WHERE id = ${id}`);
      if (slug === 'od184-confirmed') {
        await q(sql`UPDATE field_sources SET witnesses = ${JSON.stringify([{ at: '2026-08-18T05:00:00Z', value: 235, source: 'BSE', outcome: 'SUPPLIED' }])}::jsonb
          WHERE ipo_id = ${id} AND table_name = 'ipos' AND field_name = 'priceRangeMax'`);
      }
      if (slug === 'od184-document') {
        await q(sql`UPDATE field_sources SET witnesses = ${JSON.stringify([{ at: '2026-08-18T05:00:00Z', value: 235, source: 'DOC', outcome: 'SUPPLIED', docType: 'RHP' }])}::jsonb
          WHERE ipo_id = ${id} AND table_name = 'ipos' AND field_name = 'priceRangeMax'`);
      }
      if (f.page) fs.copyFileSync(path.join(PAGES, `${f.page}.html`), path.join(pagesDir, `${f.pageId}.html`));
      ids.push(id);
    }
    await judgedLinks((raw) => q(sql.raw(raw)), 'od184-');
    reportFile = path.join(tmp, 'report.json');
    fs.writeFileSync(reportFile, JSON.stringify(REPORT));
  });

  afterAll(async () => {
    await cleanup();
    await cleanupTestDb();
  });

  it('a dry run prints each verdict, reads no page for a band that agrees, and writes nothing', async () => {
    const before = await snapshot();
    const r = run([]);
    expect(r.code, r.out).toBe(0);
    for (const line of [
      'NOOP_SAME               od184-collapsed [LISTED] priceRangeMin', 'WRITE                   od184-collapsed [LISTED] priceRangeMax stored 227 (CHITTORGARH) page 239',
      'FILL                    od184-fixed [LISTED] priceRangeMin stored none (no source) page 203', 'FILL                    od184-fixed [LISTED] priceRangeMax',
      'SINGLE_PRICE_BOOK_BUILT od184-single-bb', 'WRITE                   od184-exchange [LISTED] priceRangeMax stored 235 (BSE) page 239', 'KEEP_HELD               od184-held [LISTED] priceRangeMax',
      'KEEP_HELD               od184-locked', 'KEEP_CREDIBLE_WITNESS   od184-confirmed [LISTED] priceRangeMax', 'FETCH_FAILED            od184-no-page',
      'KEEP_CREDIBLE_WITNESS   od184-document [LISTED] priceRangeMax', 'KEEP_ADMIN              od184-admin-blank [LISTED] priceRangeMax',
      'WRITE                   od184-exchange-one-price [LISTED] priceRangeMax stored 227 (BSE) page 239',
    ]) {
      expect(r.out).toContain(line);
    }
    expect(r.out).not.toContain('od184-agrees [');
    expect(r.out).toContain('detail pages read 11;');
    expect(await snapshot()).toEqual(before);
  });

  it("apply corrects Chittorgarh's own cap, restores the exchange's one-price band (OD-197) and fills the fixed-price blank; every other row is untouched; a second run writes nothing", async () => {
    const before = await snapshot();
    const r = run(['--apply', '--expect-db', 'ipodhan_test']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('IPOs written 4;');
    const after = await snapshot();
    expect(after['od184-collapsed']).toMatchObject({ min: 227, max: 239, status: 'LISTED', prov: 'priceRangeMax:CHITTORGARH:CHITTORGARH:227,priceRangeMin:CHITTORGARH:-:-' });
    expect(after['od184-fixed']).toMatchObject({ min: 203, max: 203, prov: 'priceRangeMax:CHITTORGARH:-:-,priceRangeMin:CHITTORGARH:-:-' });
    expect(after['od184-exchange-one-price']).toMatchObject({ min: 227, max: 239, prov: 'priceRangeMax:CHITTORGARH:BSE:227,priceRangeMin:BSE:-:-' });
    expect(after['od184-exchange']).toMatchObject({ min: 227, max: 239 }); // OD-225: BSE has no issue number, cap 235 is below the final price 239
    const rule = await q(sql`SELECT fs.data_lineage->>'rule' AS rule FROM field_sources fs JOIN ipos i ON i.id = fs.ipo_id WHERE i.slug = 'od184-exchange-one-price' AND fs.field_name = 'priceRangeMax'`);
    expect(rule[0].rule).toBe('OD-197');
    const cap = await q(sql`SELECT fs.data_lineage AS lineage FROM field_sources fs JOIN ipos i ON i.id = fs.ipo_id WHERE i.slug = 'od184-exchange' AND fs.field_name = 'priceRangeMax'`);
    expect(cap[0].lineage).toMatchObject({ rule: 'OD-225', replacedValue: 235, listPrice: 239, method: 'CHITTORGARH_DETAIL_PAGE' });
    const WRITTEN = ['od184-collapsed', 'od184-fixed', 'od184-exchange-one-price', 'od184-exchange'];
    for (const slug of Object.keys(FIXTURES).filter((s) => !WRITTEN.includes(s))) expect(after[slug], slug).toEqual(before[slug]);

    const again = run(['--apply', '--expect-db', 'ipodhan_test']);
    expect(again.code, again.out).toBe(0);
    expect(again.out).toContain('IPOs written 0;');
    expect(await snapshot()).toEqual(after);
  });

  it('apply without --expect-db, or a saved list without saved pages, is refused', () => {
    expect(run(['--apply']).code).toBe(1);
    const r = spawnSync('npx', ['tsx', 'scripts/repair-price-band-from-chittorgarh-detail.ts', '--report-file', reportFile], { cwd: SCRAPER, env: { ...process.env, REDIS_URL: '' }, encoding: 'utf8', timeout: 120_000 });
    expect(r.status).toBe(2);
  });
});
