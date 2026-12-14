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
  db: db as never, redis: null, apply: true, caller: 'test', pageGapMs: 0,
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
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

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
    expect(r.counts).toMatchObject({ FILL: 2, DUPLICATE_PAGE_ID: 2, PAGE_NO_REGISTRAR: 1, KEEP_OTHER_SOURCE: 1 });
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
    expect(r.counts.KEEP_HELD).toBeGreaterThanOrEqual(1);
    expect((await registrars())['a17-blank-closed']).toBeNull();
  });

  it('stops reading after three failed page reads in a row and writes nothing more', async () => {
    await q(sql`UPDATE ipos SET registrar = NULL, scraper_locked = false WHERE slug IN ('a17-blank-listed', 'a17-blank-closed')`);
    const r = await run({ fetchDetailHtml: async () => { throw new Error('HTTP 403'); } });
    expect(r.written).toBe(0);
    expect(r.fetchFailed).toBeGreaterThanOrEqual(1);
    expect((await registrars())['a17-blank-listed']).toBeNull();
  });
});
