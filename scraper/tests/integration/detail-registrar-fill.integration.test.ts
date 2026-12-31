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
  'a17-admin-cleared': ['959008', 'LISTED', null],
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
  db: db as never, redis: null, apply: true, caller: 'test', pageGapMs: 0, skipSlugs: new Set<string>(), pageIsOwn: async () => true,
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
    await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence) SELECT id, 'ipos', 'registrar', 'ADMIN'::scraper_source, 100 FROM ipos WHERE slug = 'a17-admin-cleared'`);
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

  it('2A.5: a page the judge refuses gives no registrar', async () => {
    fetched.length = 0;
    const r = await run({ pageIsOwn: async () => false });
    expect(r).toMatchObject({ written: 0, fetchFailed: 0, fetchAborted: false });
    expect(r.counts.PAGE_NOT_OWN).toBe(fetched.length);
    expect(fetched.length).toBeGreaterThan(0);
    expect((await registrars())['a17-blank-listed']).toBeNull();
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
    // OD-223: a value-less BSE provenance row on a blank owns nothing, so it fills; an ADMIN row keeps its blank.
    expect(now['a17-other-source']).toBe('Kfin Technologies Ltd.');
    expect(now['a17-admin-cleared']).toBeNull();
    expect(r.writtenSlugs.sort()).toEqual(['a17-blank-closed', 'a17-blank-listed', 'a17-other-source']);
    expect(r.counts).toMatchObject({ 'registrar:FILL': 3, 'registrar:DUPLICATE_PAGE_ID': 2, 'registrar:PAGE_NO_REGISTRAR': 1, 'registrar:KEEP_OTHER_SOURCE': 1 });
    expect(Object.keys(r.counts).some((k) => k.startsWith('lotSize:'))).toBe(false);
    // the stored, upcoming and shared-page rows were never read
    expect(fetched.some((u) => u.includes('959003') || u.includes('959004') || u.includes('959005') || u.includes('959008'))).toBe(false);
    expect(fetched.some((u) => u.includes('959007'))).toBe(true);
    const prov = await q(sql`SELECT f.source::text AS source, f.data_lineage->>'tool' AS tool FROM field_sources f JOIN ipos i ON i.id = f.ipo_id
      WHERE i.slug = 'a17-blank-listed' AND f.table_name = 'ipos' AND f.field_name = 'registrar'`);
    expect(prov).toEqual([{ source: 'CHITTORGARH', tool: 'detail-registrar-fill' }]);
    // The fill replaced the BSE row: source CHITTORGARH, confidence 60, lineage tool and od.
    const over = await q(sql`SELECT f.source::text AS source, f.confidence AS confidence, f.data_lineage->>'tool' AS tool, f.data_lineage->>'od' AS od FROM field_sources f JOIN ipos i ON i.id = f.ipo_id
      WHERE i.slug = 'a17-other-source' AND f.table_name = 'ipos' AND f.field_name = 'registrar'`);
    expect(over).toEqual([{ source: 'CHITTORGARH', confidence: 60, tool: 'detail-registrar-fill', od: 'OD-187' }]);
    const admin = await q(sql`SELECT f.source::text AS source FROM field_sources f JOIN ipos i ON i.id = f.ipo_id
      WHERE i.slug = 'a17-admin-cleared' AND f.table_name = 'ipos' AND f.field_name = 'registrar'`);
    expect(admin).toEqual([{ source: 'ADMIN' }]);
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
    'lot17-prov': ['959111', 'LISTED', 'SME', 1500, null],       // blank lot with an NSE provenance row and no value: fills (OD-223)
    'lot17-admin': ['959112', 'LISTED', 'SME', 1500, null],      // blank lot an admin cleared: kept
    'lot17-main': ['959109', 'LISTED', 'MAINBOARD', 140, null],  // mainboard: filled since OD-236 (lot 94 x cap 140 is inside the mainboard window)
    'lot17-noseg': ['959110', 'LISTED', null, 140, null],        // no segment: never read, never filled
  };
  const lotPage = (id: string) => {
    if (id === '959107') return '<html>no lot printed</html>';
    const v = id === '959103' ? '2,000' : '94';
    return `<html><a title="IPO Registrar Review" class="registrar-name" href="/x/">Kfin Technologies Ltd.</a><table><tr><td><span class="text-end"><a title="Lot Size" href="/keyword/lot-size/213/">Lot Size</a></span></td><td class="text-end"><span class="text-end">${v} Shares</span></td></tr></table></html>`;
  };
  const lots = async () => Object.fromEntries((await q(sql`SELECT slug, lot_size FROM ipos WHERE slug LIKE 'lot17-%'`)).map((r) => [r.slug, r.lot_size]));
  const runLot = (over = {}) => runRegistrarFillPass({
    db: db as never, redis: null, apply: true, caller: 'test', pageGapMs: 0, fillLotSize: true, skipSlugs: new Set<string>(), pageIsOwn: async () => true,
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
    await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence) SELECT id, 'ipos', 'lotSize', 'NSE'::scraper_source, 90 FROM ipos WHERE slug = 'lot17-prov'`);
    await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence) SELECT id, 'ipos', 'lotSize', 'ADMIN'::scraper_source, 100 FROM ipos WHERE slug = 'lot17-admin'`);
    await q(sql`UPDATE ipos SET scraper_locked = true WHERE slug = 'lot17-held'`);
    await q(sql`UPDATE ipos SET face_value = 10 WHERE slug LIKE 'lot17-%'`); // OD-243: these rows test the lot only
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
    expect(now['lot17-main']).toBe(94); // OD-236
    expect(now['lot17-noseg']).toBeNull();
    expect(now['lot17-sme']).toBe(2000);
    expect(now['lot17-refused']).toBeNull();
    expect(now['lot17-stored']).toBe(94);
    expect(now['lot17-noband']).toBeNull();
    expect(now['lot17-nolot']).toBeNull();
    expect(now['lot17-held']).toBeNull();
    expect(now['lot17-prov']).toBe(94); // OD-223: the value-less NSE row owned nothing
    expect(now['lot17-admin']).toBeNull();
    expect(now['lot17-doc']).toBeNull();
    expect(r.counts['lotSize:NO_BAND']).toBeGreaterThanOrEqual(1);
    expect(r.counts).toMatchObject({ 'lotSize:FILL': 4, 'lotSize:KEEP_OTHER_SOURCE': 1, 'lotSize:LOT_ECONOMICS_REFUSED': 1, 'lotSize:PAGE_NO_LOT': 1, 'lotSize:KEEP_HELD': 1, 'lotSize:KEEP_DOCUMENT': 1 });
    const provOverNse = await q(sql`SELECT f.source::text AS source, f.confidence AS confidence, f.data_lineage->>'od' AS od FROM field_sources f JOIN ipos i ON i.id = f.ipo_id
      WHERE i.slug = 'lot17-prov' AND f.table_name = 'ipos' AND f.field_name = 'lotSize'`);
    expect(provOverNse).toEqual([{ source: 'CHITTORGARH', confidence: 60, od: 'OD-201' }]);
    const prov = await q(sql`SELECT f.source::text AS source, f.data_lineage->>'od' AS od FROM field_sources f JOIN ipos i ON i.id = f.ipo_id
      WHERE i.slug = 'lot17-sme2' AND f.table_name = 'ipos' AND f.field_name = 'lotSize'`);
    expect(prov).toEqual([{ source: 'CHITTORGARH', od: 'OD-201' }]);
  });

  it('a second run changes nothing', async () => {
    const r = await runLot();
    expect(r.written).toBe(0);
  });
});

describe.skipIf(!process.env.DATABASE_URL)('OD-207 replace of a Chittorgarh-written lot outside the SEBI window, on real Postgres', () => {
  // slug -> [page id, segment, cap, stored lot, lot source, page lot]
  type Fx = [string, string, number, number, string | null, number];
  const REPL: Record<string, Fx> = {
    'lot18-narm': ['959201', 'SME', 515, 100, 'CHITTORGARH', 240],        // 51,500 -> 123,600: replaced
    'lot18-stall': ['959202', 'MAINBOARD', 90, 4000, 'CHITTORGARH', 165], // 360,000 -> 14,850: replaced
    'lot18-bse': ['959203', 'SME', 515, 100, 'BSE', 240],                 // exchange-owned: kept
    'lot18-none': ['959204', 'SME', 515, 100, null, 240],                 // no provenance row (OD-217): replaced
    'lot18-pageout': ['959205', 'SME', 515, 100, 'CHITTORGARH', 50],      // page lot also out of window: kept
    'lot18-ok': ['959206', 'SME', 515, 240, 'CHITTORGARH', 250],          // stored in window: never read
    'lot18-held': ['959207', 'SME', 515, 100, 'CHITTORGARH', 240],
    'lot18-face': ['959208', 'SME', 515, 100, null, 240],                 // cap equals face value (mis-filed band): kept until the band is repaired
  };
  const pageOf = (id: string) => {
    const lot = Object.values(REPL).find((f) => f[0] === id)![5];
    return `<html><a title="IPO Registrar Review" class="registrar-name" href="/x/">Kfin Technologies Ltd.</a><table><tr><td><span class="text-end"><a title="Lot Size" href="/keyword/lot-size/213/">Lot Size</a></span></td><td class="text-end"><span class="text-end">${lot} Shares</span></td></tr></table></html>`;
  };
  let db2: Awaited<ReturnType<typeof getTestDb>>;
  const q2 = async (query: ReturnType<typeof sql>) => ((await db2.execute(query)) as { rows: Array<Record<string, any>> }).rows;
  const lots2 = async () => Object.fromEntries((await q2(sql`SELECT slug, lot_size FROM ipos WHERE slug LIKE 'lot18-%'`)).map((r) => [r.slug, r.lot_size]));
  const fetched2: string[] = [];
  const runRep = (over = {}) => runRegistrarFillPass({
    db: db2 as never, redis: null, apply: true, caller: 'test', pageGapMs: 0, fillLotSize: true, skipSlugs: new Set<string>(), pageIsOwn: async () => true,
    fetchDetailHtml: async (url: string) => { fetched2.push(url); return pageOf(/\/(\d+)\/?$/.exec(url)![1]); }, ...over,
  });
  beforeAll(async () => {
    db2 = await getTestDb();
    await q2(sql`DELETE FROM ipos WHERE slug LIKE 'lot18-%'`);
    for (const [slug, [pageId, segment, cap, lot, src]] of Object.entries(REPL)) {
      await q2(sql`INSERT INTO ipos (company_name, slug, status, offering_type, segment, registrar, price_range_max, lot_size, listing_exchanges, verifier_url)
        VALUES (${slug}, ${slug}, 'LISTED'::ipo_status, 'IPO', ${segment}::segment, 'Kfin Technologies Ltd.', ${cap}, ${lot},
                ${segment === 'SME' ? '["NSE"]' : '["NSE","BSE"]'}::jsonb, ${`https://www.chittorgarh.com/ipo/x-ipo/${pageId}/`})`);
      if (src) await q2(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence) SELECT id, 'ipos', 'lotSize', ${src}::scraper_source, 100 FROM ipos WHERE slug = ${slug}`);
    }
    await q2(sql`UPDATE ipos SET scraper_locked = true WHERE slug = 'lot18-held'`);
    await q2(sql`UPDATE ipos SET face_value = 10 WHERE slug LIKE 'lot18-%'`); // OD-243: these rows test the lot only
    await q2(sql`UPDATE ipos SET face_value = 515 WHERE slug = 'lot18-face'`);
  });
  afterAll(async () => { await q2(sql`DELETE FROM ipos WHERE slug LIKE 'lot18-%'`); });

  it('with the flag off nothing is read or replaced', async () => {
    fetched2.length = 0;
    await runRep({ fillLotSize: false });
    expect((await lots2())['lot18-narm']).toBe(100);
    expect(fetched2.filter((u) => /\/9592\d\d\//.test(u))).toEqual([]);
  });

  it('replaces only a Chittorgarh-owned impossible lot, with the old value in provenance, and reads nothing else', async () => {
    fetched2.length = 0;
    const r = await runRep();
    const now = await lots2();
    expect(now).toMatchObject({ 'lot18-narm': 240, 'lot18-stall': 165, 'lot18-bse': 100, 'lot18-none': 240, 'lot18-pageout': 100, 'lot18-ok': 240, 'lot18-held': 100, 'lot18-face': 100 });
    expect(r.counts).toMatchObject({ 'lotReplace:REPLACE': 3, 'lotReplace:STILL_OUT_OF_WINDOW': 1 });
    expect(fetched2.some((u) => u.includes('/959206/'))).toBe(false);
    const prov = await q2(sql`SELECT f.source::text AS source, f.previous_value AS prev, f.data_lineage->>'od' AS od, f.data_lineage->>'method' AS method
      FROM field_sources f JOIN ipos i ON i.id = f.ipo_id WHERE i.slug = 'lot18-narm' AND f.table_name = 'ipos' AND f.field_name = 'lotSize'`);
    expect(prov).toEqual([{ source: 'CHITTORGARH', prev: '100', od: 'OD-207', method: 'CHITTORGARH_DETAIL_PAGE_REPLACE' }]);
    const provNone = await q2(sql`SELECT f.source::text AS source, f.previous_value AS prev, f.data_lineage->>'od' AS od, f.data_lineage->>'method' AS method
      FROM field_sources f JOIN ipos i ON i.id = f.ipo_id WHERE i.slug = 'lot18-none' AND f.table_name = 'ipos' AND f.field_name = 'lotSize'`);
    expect(provNone).toEqual([{ source: 'CHITTORGARH', prev: '100', od: 'OD-217', method: 'CHITTORGARH_DETAIL_PAGE_REPLACE_UNTRACKED' }]);
  });

  it('a second run writes nothing', async () => {
    const r = await runRep();
    expect(r.written).toBe(0);
  });
});

describe.skipIf(!process.env.DATABASE_URL)('OD-243 blank lot and face value of live and listed rows, on real Postgres', () => {
  // slug -> [page id, status, segment, cap, stored lot, stored face value, page lot, page face value]
  type Fv = [string, string, string, number | null, number | null, number | null, number | null, string | null];
  const FV: Record<string, Fv> = {
    'fv43-upcoming-main': ['959301', 'UPCOMING', 'MAINBOARD', 98, null, null, 153, '2'],   // Sagar Defence shape: 153 x 98 = 14,994
    'fv43-open-sme': ['959302', 'OPEN', 'SME', 108, null, null, 1200, '10'],              // 1,200 x 108 = 129,600
    'fv43-upcoming-noband': ['959303', 'UPCOMING', 'MAINBOARD', null, null, null, 153, '2'], // no settled band: lot waits, face value fills
    'fv43-upcoming-badlot': ['959304', 'UPCOMING', 'MAINBOARD', 98, null, null, 40, '5'],  // 40 x 98 = 3,920 is under the window: lot refused, face value fills
    'fv43-listed-blank': ['959305', 'LISTED', 'MAINBOARD', 98, 153, null, 153, '1'],       // listed row with only the face value blank
    'fv43-stored-differs': ['959306', 'LISTED', 'MAINBOARD', 98, 153, 10, 153, '2'],       // stored 10, page 2: never replaced here
    'fv43-odd': ['959307', 'LISTED', 'MAINBOARD', 98, 153, null, 153, '2.5'],              // not in {1,2,5,10}: refused
    'fv43-admin': ['959308', 'LISTED', 'MAINBOARD', 98, 153, null, 153, '2'],              // admin cleared the blank: kept
    'fv43-live-noreg': ['959309', 'UPCOMING', 'MAINBOARD', 98, 153, 2, 153, '2'],          // complete live row: not read
    'fv43-doc': ['959310', 'UPCOMING', 'MAINBOARD', 98, null, null, 153, '2'],             // a document receipt covers both: kept
  };
  const pageOf = (id: string) => {
    const f = Object.values(FV).find((x) => x[0] === id)!;
    const lot = f[6] === null ? '' : `<ul class="ipo-stats"><li class="ipo-stat ipo-stat--lot"><span class="ipo-stat__label"><span data-component="keyword-popup" data-record-id="213"><a title="Lot Size" href="/keyword/lot-size/213/">Lot Size</a></span></span><span class="ipo-stat__value">${f[6]} Shares</span></li></ul>`;
    const fv = f[7] === null ? '' : `<dl class="ipo-dl"><div class="ipo-fact"><dt><span data-component="keyword-popup" data-record-id="279"><a title="Face Value" href="/keyword/face-value/279/">Face Value</a></span></dt><dd>\u20b9<!-- -->${f[7]}<!-- --> per share</dd></div></dl>`;
    return `<html>${lot}${fv}</html>`;
  };
  let db3: Awaited<ReturnType<typeof getTestDb>>;
  const q3 = async (query: ReturnType<typeof sql>) => ((await db3.execute(query)) as { rows: Array<Record<string, any>> }).rows;
  const state = async () => Object.fromEntries((await q3(sql`SELECT slug, lot_size, face_value, registrar FROM ipos WHERE slug LIKE 'fv43-%'`)).map((r) => [r.slug, r]));
  const fetched3: string[] = [];
  const runFv = (over = {}) => runRegistrarFillPass({
    db: db3 as never, redis: null, apply: true, caller: 'test', pageGapMs: 0, fillLotSize: true, skipSlugs: new Set<string>(), pageIsOwn: async () => true,
    fetchDetailHtml: async (url: string) => { fetched3.push(url); return pageOf(/\/(\d+)\/?$/.exec(url)![1]); }, ...over,
  });
  beforeAll(async () => {
    db3 = await getTestDb();
    await q3(sql`DELETE FROM ipos WHERE slug LIKE 'fv43-%'`);
    for (const [slug, [pageId, status, segment, cap, lot, face]] of Object.entries(FV)) {
      await q3(sql`INSERT INTO ipos (company_name, slug, status, offering_type, segment, price_range_max, lot_size, face_value, listing_exchanges, verifier_url)
        VALUES (${slug}, ${slug}, ${status}::ipo_status, 'IPO', ${segment}::segment, ${cap}, ${lot}, ${face},
                ${segment === 'SME' ? '["NSE"]' : '["NSE","BSE"]'}::jsonb, ${`https://www.chittorgarh.com/ipo/x-ipo/${pageId}/`})`);
    }
    await q3(sql`UPDATE ipos SET registrar = 'Kfin Technologies Ltd.' WHERE slug LIKE 'fv43-%' AND status = 'LISTED'`); // the registrar step is not under test
    await q3(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence) SELECT id, 'ipos', 'faceValue', 'ADMIN'::scraper_source, 100 FROM ipos WHERE slug = 'fv43-admin'`);
    await q3(sql`INSERT INTO documents (ipo_id, type, title, url, is_active) SELECT id, 'PRICE_BAND_AD', 'fv43 doc', 'https://example.test/fv43-doc.pdf', true FROM ipos WHERE slug = 'fv43-doc'`);
    await q3(sql`INSERT INTO document_field_receipts (document_id, table_name, field_name, value, source_text)
      SELECT d.id, 'ipos', f.name, '1', 'TEXT' FROM documents d JOIN ipos i ON i.id = d.ipo_id CROSS JOIN (VALUES ('lot_size'), ('face_value')) AS f(name) WHERE i.slug = 'fv43-doc'`);
  });
  afterAll(async () => { await q3(sql`DELETE FROM ipos WHERE slug LIKE 'fv43-%'`); });

  it('with the flag off nothing is read or written', async () => {
    fetched3.length = 0;
    await runFv({ fillLotSize: false });
    expect(fetched3.filter((u) => /\/9593\d\d\//.test(u))).toEqual([]);
    expect((await state())['fv43-upcoming-main']).toMatchObject({ lot_size: null, face_value: null });
  });

  it('fills a blank lot and face value of UPCOMING and OPEN rows and a blank face value of listed rows, never replacing', async () => {
    fetched3.length = 0;
    const r = await runFv();
    const now = await state();
    expect(now['fv43-upcoming-main']).toMatchObject({ lot_size: 153, face_value: 2 });
    expect(now['fv43-open-sme']).toMatchObject({ lot_size: 1200, face_value: 10 });
    expect(now['fv43-upcoming-noband']).toMatchObject({ lot_size: null, face_value: 2 });
    expect(now['fv43-upcoming-badlot']).toMatchObject({ lot_size: null, face_value: 5 });
    expect(now['fv43-listed-blank']).toMatchObject({ lot_size: 153, face_value: 1 });
    expect(now['fv43-stored-differs']).toMatchObject({ lot_size: 153, face_value: 10 });
    expect(now['fv43-odd']).toMatchObject({ face_value: null });
    expect(now['fv43-admin']).toMatchObject({ face_value: null });
    expect(now['fv43-doc']).toMatchObject({ lot_size: null, face_value: null });
    // a live row never gets a registrar from this pass, and a complete live row is not read
    expect(now['fv43-upcoming-main'].registrar).toBeNull();
    expect(fetched3.some((u) => u.includes('/959309/'))).toBe(false);
    expect(r.counts).toMatchObject({ 'faceValue:FACE_VALUE_NOT_ALLOWED': 1, 'faceValue:KEEP_OTHER_SOURCE': 1, 'faceValue:KEEP_DOCUMENT': 1, 'lotSize:NO_BAND': 1, 'lotSize:LOT_ECONOMICS_REFUSED': 1, 'lotSize:KEEP_DOCUMENT': 1 });
    const prov = await q3(sql`SELECT f.field_name AS field, f.source::text AS source, f.confidence AS confidence, f.data_lineage->>'od' AS od FROM field_sources f JOIN ipos i ON i.id = f.ipo_id
      WHERE i.slug = 'fv43-upcoming-main' AND f.table_name = 'ipos' AND f.field_name IN ('lotSize', 'faceValue') ORDER BY f.field_name`);
    expect(prov).toEqual([{ field: 'faceValue', source: 'CHITTORGARH', confidence: 60, od: 'OD-243' }, { field: 'lotSize', source: 'CHITTORGARH', confidence: 60, od: 'OD-243' }]);
  });

  it('a second run changes nothing', async () => {
    const r = await runFv();
    expect(r.written).toBe(0);
  });
});
