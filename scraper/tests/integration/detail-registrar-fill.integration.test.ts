import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runRegistrarFillPass } from '../../src/services/detail-registrar-fill';

/**
 * A17 on real Postgres (ipodhan_test): the daily registrar fill, in process, detail pages served from memory.
 * Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/detail-registrar-fill.integration.test.ts
 */
// slug -> [page id, status, stored registrar]
type Fx = [string, string, string | null];
const FIXTURES: Record<string, Fx> = {
  'a17-blank-listed': ['959001', 'LISTED', null],
  'a17-blank-closed': ['959002', 'CLOSED', ''],
  'a17-stored': ['959003', 'LISTED', 'MUFG Intime India Pvt Ltd'],
  'a17-upcoming': ['959004', 'UPCOMING', null],
  'a17-shared-a': ['959005', 'LISTED', null],
  'a17-shared-b': ['959005', 'LISTED', null],
  'a17-none-printed': ['959006', 'LISTED', null],
  'a17-other-source': ['959007', 'LISTED', null],
};
const pageFor = (id: string) => (id === '959006'
  ? '<html>nothing</html>'
  : `<html><a title="IPO Registrar Review" class="registrar-name" href="/report/ipo-registrar-review/114/2/">Kfin Technologies Ltd.</a><!-- ${id} --></html>`);
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const registrars = async () => Object.fromEntries((await q(sql`SELECT slug, registrar FROM ipos WHERE slug LIKE 'a17-%'`)).map((r) => [r.slug, r.registrar]));
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'a17-%'`);
const fetched: string[] = [];
const run = (over = {}) => runRegistrarFillPass({
  db: db as never, redis: null, apply: true, caller: 'test', pageGapMs: 0, skipSlugs: new Set<string>(),
  fetchDetailHtml: async (url: string) => { fetched.push(url); return pageFor(/\/(\d+)\/?$/.exec(url)![1]); }, ...over,
});

describe.skipIf(!process.env.DATABASE_URL)('daily registrar fill (A17) on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    for (const [slug, [pageId, status, registrar]] of Object.entries(FIXTURES)) {
      await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, registrar, verifier_url)
        VALUES (${slug}, ${slug}, ${status}::ipo_status, 'IPO', ${registrar}, ${`https://www.chittorgarh.com/ipo/x-ipo/${pageId}/`})`);
    }
    await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence) SELECT id, 'ipos', 'registrar', 'BSE'::scraper_source, 90 FROM ipos WHERE slug = 'a17-other-source'`);
  });
  afterAll(async () => { await cleanup(); await q(sql`DELETE FROM ipos WHERE slug LIKE 'lot17-%'`); await cleanupTestDb(); });

  it('E1674: a row in the unsafe-link set is not read or written; a missing set throws', async () => {
    fetched.length = 0;
    const r = await run({ skipSlugs: new Set(Object.keys(FIXTURES)) });
    expect(r.written).toBe(0);
    expect(fetched).toEqual([]);
    expect((await registrars())['a17-blank-listed']).toBeNull();
    await expect(run({ skipSlugs: undefined })).rejects.toThrow(/skipSlugs is required/);
  });

  it('dry run reads and writes nothing stored', async () => {
    const r = await run({ apply: false });
    expect(r.written).toBe(0);
    expect((await registrars())['a17-blank-listed']).toBeNull();
  });

  it('fills blank CLOSED and LISTED rows once, with provenance, and keeps everything else', async () => {
    fetched.length = 0;
    const r = await run();
    const now = await registrars();
    expect(now['a17-blank-listed']).toBe('Kfin Technologies Ltd.');
    expect(now['a17-blank-closed']).toBe('Kfin Technologies Ltd.');
    expect(now['a17-stored']).toBe('MUFG Intime India Pvt Ltd');
    expect(now['a17-upcoming']).toBeNull();
    expect(now['a17-shared-a']).toBeNull();
    expect(now['a17-shared-b']).toBeNull();
    expect(now['a17-none-printed']).toBeNull();
    expect(now['a17-other-source']).toBeNull();
    expect(r.writtenSlugs.sort()).toEqual(['a17-blank-closed', 'a17-blank-listed']);
    expect(r.counts).toMatchObject({ 'registrar:FILL': 2, 'registrar:DUPLICATE_PAGE_ID': 2, 'registrar:PAGE_NO_REGISTRAR': 1, 'registrar:KEEP_OTHER_SOURCE': 1 });
    expect(Object.keys(r.counts).some((k) => k.startsWith('lotSize:'))).toBe(false);
    // the stored, upcoming and shared-page rows were never read
    expect(fetched.some((u) => u.includes('959003') || u.includes('959004') || u.includes('959005') || u.includes('959007'))).toBe(false);
    const prov = await q(sql`SELECT f.source::text AS source, f.data_lineage->>'tool' AS tool FROM field_sources f JOIN ipos i ON i.id = f.ipo_id
      WHERE i.slug = 'a17-blank-listed' AND f.table_name = 'ipos' AND f.field_name = 'registrar'`);
    expect(prov).toEqual([{ source: 'CHITTORGARH', tool: 'detail-registrar-fill' }]);
  });

  it('a second run changes nothing', async () => {
    const r = await run();
    expect(r.written).toBe(0);
    expect(r.writtenSlugs).toEqual([]);
  });

  it('keeps an admin-locked row blank', async () => {
    await q(sql`UPDATE ipos SET registrar = NULL, scraper_locked = true WHERE slug = 'a17-blank-closed'`);
    const r = await run();
    expect(r.counts['registrar:KEEP_HELD']).toBeGreaterThanOrEqual(1);
    expect((await registrars())['a17-blank-closed']).toBeNull();
  });

  it('stops reading after three failed page reads in a row and writes nothing more', async () => {
    await q(sql`UPDATE ipos SET registrar = NULL, scraper_locked = false WHERE slug IN ('a17-blank-listed', 'a17-blank-closed')`);
    const r = await run({ fetchDetailHtml: async () => { throw new Error('HTTP 403'); } });
    expect(r.written).toBe(0);
    expect(r.fetchFailed).toBeGreaterThanOrEqual(1);
    expect((await registrars())['a17-blank-listed']).toBeNull();
  });

  // Lot size (OD-201), behind the flag. slug -> [page id, status, segment, band cap, stored lot]
  const LOTS: Record<string, [string, string, string | null, number | null, number | null]> = {
    'lot17-refused': ['959101', 'LISTED', 'SME', 40, null],      // 94 x 40 = 3,760 is under the SME floor of 100,000: refused
    'lot17-sme2': ['959102', 'LISTED', 'SME', 1500, null],       // 94 x 1,500 = 141,000: fills
    'lot17-sme': ['959103', 'CLOSED', 'SME', 100, null],         // 2,000 x 100 = 200,000: fills
    'lot17-stored': ['959104', 'LISTED', 'SME', 1500, 94],
    'lot17-noband': ['959105', 'LISTED', 'SME', null, null],
    'lot17-doc': ['959106', 'LISTED', 'SME', 1500, null],
    'lot17-nolot': ['959107', 'LISTED', 'SME', 1500, null],
    'lot17-held': ['959108', 'LISTED', 'SME', 1500, null],
    'lot17-main': ['959109', 'LISTED', 'MAINBOARD', 140, null],  // mainboard: never read, never filled
    'lot17-noseg': ['959110', 'LISTED', null, 140, null],        // no segment: never read, never filled
  };
  const lotPage = (id: string) => {
    if (id === '959107') return '<html>no lot printed</html>';
    const v = id === '959103' ? '2,000' : '94';
    return `<html><a title="IPO Registrar Review" class="registrar-name" href="/x/">Kfin Technologies Ltd.</a><table><tr><td><span class="text-end"><a title="Lot Size" href="/keyword/lot-size/213/">Lot Size</a></span></td><td class="text-end"><span class="text-end">${v} Shares</span></td></tr></table></html>`;
  };
  const lots = async () => Object.fromEntries((await q(sql`SELECT slug, lot_size FROM ipos WHERE slug LIKE 'lot17-%'`)).map((r) => [r.slug, r.lot_size]));
  const runLot = (over = {}) => runRegistrarFillPass({
    db: db as never, redis: null, apply: true, caller: 'test', pageGapMs: 0, fillLotSize: true, skipSlugs: new Set<string>(),
    fetchDetailHtml: async (url: string) => lotPage(/\/(\d+)\/?$/.exec(url)![1]), ...over,
  });
  beforeAll(async () => {
    db = await getTestDb(); // hooks run in parallel: this block owns only its own lot17-% rows
    await q(sql`DELETE FROM ipos WHERE slug LIKE 'lot17-%'`);
    for (const [slug, [pageId, status, segment, cap, lot]] of Object.entries(LOTS)) {
      await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, segment, registrar, price_range_max, lot_size, listing_exchanges, verifier_url)
        VALUES (${slug}, ${slug}, ${status}::ipo_status, 'IPO', ${segment}::segment, 'Kfin Technologies Ltd.', ${cap}, ${lot},
                ${segment === 'SME' ? '["NSE"]' : '["NSE","BSE"]'}::jsonb, ${`https://www.chittorgarh.com/ipo/x-ipo/${pageId}/`})`);
    }
    await q(sql`INSERT INTO documents (ipo_id, type, title, url, is_active) SELECT id, 'PRICE_BAND_AD', 'lot17 doc', 'https://example.test/lot17-doc.pdf', true FROM ipos WHERE slug = 'lot17-doc'`);
    await q(sql`INSERT INTO document_field_receipts (document_id, table_name, field_name, value, source_text)
      SELECT d.id, 'ipos', 'lot_size', '90', 'TEXT' FROM documents d JOIN ipos i ON i.id = d.ipo_id WHERE i.slug = 'lot17-doc'`);
    await q(sql`UPDATE ipos SET scraper_locked = true WHERE slug = 'lot17-held'`);
  });

  it('with the flag off no lot is read or written', async () => {
    const r = await runLot({ fillLotSize: false });
    expect((await lots())['lot17-sme2']).toBeNull();
    expect(Object.keys(r.counts).some((k) => k.startsWith('lotSize:'))).toBe(false);
  });

  it('fills a blank lot that passes the economics window, with provenance, and keeps everything else', async () => {
    const r = await runLot();
    const now = await lots();
    expect(now['lot17-sme2']).toBe(94);
    expect(now['lot17-main']).toBeNull();
    expect(now['lot17-noseg']).toBeNull();
    expect(now['lot17-sme']).toBe(2000);
    expect(now['lot17-refused']).toBeNull();
    expect(now['lot17-stored']).toBe(94);
    expect(now['lot17-noband']).toBeNull();
    expect(now['lot17-nolot']).toBeNull();
    expect(now['lot17-held']).toBeNull();
    expect(now['lot17-doc']).toBeNull();
    expect(r.counts['lotSize:NO_BAND']).toBeGreaterThanOrEqual(1);
    expect(r.counts).toMatchObject({ 'lotSize:FILL': 2, 'lotSize:LOT_ECONOMICS_REFUSED': 1, 'lotSize:PAGE_NO_LOT': 1, 'lotSize:KEEP_HELD': 1, 'lotSize:KEEP_DOCUMENT': 1 });
    const prov = await q(sql`SELECT f.source::text AS source, f.data_lineage->>'od' AS od FROM field_sources f JOIN ipos i ON i.id = f.ipo_id
      WHERE i.slug = 'lot17-sme2' AND f.table_name = 'ipos' AND f.field_name = 'lotSize'`);
    expect(prov).toEqual([{ source: 'CHITTORGARH', od: 'OD-201' }]);
  });

  it('a second run changes nothing', async () => {
    const r = await runLot();
    expect(r.written).toBe(0);
  });
});
