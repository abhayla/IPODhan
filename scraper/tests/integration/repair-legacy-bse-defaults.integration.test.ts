import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { findLegacyBseDefaults, blankLegacyDefaults } from '../../scripts/repair-legacy-bse-defaults';

/**
 * Legacy BSE default repair planner on real Postgres (ipodhan_test). The decision is the pure function in
 * src/services/legacy-bse-default-decision.ts; this proves the SQL that feeds it provenance, and the atomic blank.
 * Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/repair-legacy-bse-defaults.integration.test.ts
 */
// slug -> [segment, lot, issueSize, lot source, segment source (null = no row), issue size source, witnesses on lot]
type Fx = ['MAINBOARD' | 'SME', number, number, string | null, string | null, string | null, boolean];
const FX: Record<string, Fx> = {
  'lbd-aaa': ['MAINBOARD', 100, 100000000, 'BSE', null, 'BSE', false],            // AAA Technologies as stored on prod
  'lbd-cms': ['MAINBOARD', 69, 110000000000, 'BSE', null, 'BSE', false],        // real lot, size proves mainboard: untouched
  'lbd-chittorgarh': ['MAINBOARD', 100, 100000000, 'CHITTORGARH', 'NSE', 'CHITTORGARH', false], // other sources own it
  'lbd-witnessed': ['SME', 100, 102300000, 'BSE', 'NSE', 'BSE', true],            // lot 100 corroborated by a witness
  'lbd-roundsmall': ['MAINBOARD', 100, 150000000, 'BSE', null, 'BSE', false],      // real small round mainboard issue; a second source owns the band: untouched
  'lbd-admin': ['MAINBOARD', 100, 100000000, 'ADMIN', null, 'BSE', false],        // admin-owned: never touched
};
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (t: ReturnType<typeof sql>) => ((await db.execute(t)) as { rows: any[] }).rows;
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'lbd-%'`);

describe.skipIf(!process.env.DATABASE_URL)('legacy BSE default repair planner on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    for (const [slug, [segment, lot, size, lotSrc, segSrc, sizeSrc, witnessed]] of Object.entries(FX)) {
      const rows = await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, segment, lot_size, issue_size)
        VALUES (${slug}, ${slug}, 'LISTED', 'IPO', ${segment}::segment, ${lot}, ${size}) RETURNING id`);
      const id = rows[0].id;
      const put = async (field: string, src: string | null, w = false) => {
        if (!src) return;
        await q(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, witnesses, updated_by)
          VALUES (${id}, 'ipos', '', ${field}, ${src}::scraper_source, 100, ${w ? JSON.stringify([{ source: 'CHITTORGARH', value: '100', at: '2026-12-01' }]) : null}::jsonb, 'SYSTEM')`);
      };
      await put('lotSize', lotSrc, witnessed);
      await put('segment', segSrc);
      await put('issueSize', sizeSrc);
      if (slug === 'lbd-roundsmall') await put('priceRangeMin', 'CHITTORGARH');
    }
  });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('plans exactly the uncorroborated BSE-default rows, with the fields to blank', async () => {
    const { plans } = await findLegacyBseDefaults(db as never);
    const mine = Object.fromEntries(plans.filter((p) => p.slug.startsWith('lbd-')).map((p) => [p.slug, p.fields]));
    expect(mine).toEqual({ 'lbd-aaa': ['lotSize', 'segment', 'issueSize'] });
  });

  it('apply: blanks lot, segment and size atomically, retires BSE provenance, then a second run is a no-op', async () => {
    const { plans } = await findLegacyBseDefaults(db as never);
    const a = plans.find((p) => p.slug === 'lbd-aaa')!;
    expect(await blankLegacyDefaults(db as never, a)).toBe('BLANKED');
    const r = await q(sql`SELECT segment, lot_size, issue_size FROM ipos WHERE id = ${a.ipoId}::uuid`);
    expect(r[0]).toEqual({ segment: null, lot_size: null, issue_size: null });
    expect(await q(sql`SELECT 1 FROM field_sources WHERE ipo_id = ${a.ipoId}::uuid AND field_name IN ('lotSize','issueSize')`)).toHaveLength(0);
    expect(await q(sql`SELECT 1 FROM field_sources_retired WHERE ipo_id = ${a.ipoId}::uuid AND field_name IN ('lotSize','issueSize')`)).toHaveLength(2);
    expect(await blankLegacyDefaults(db as never, a)).toBe('CHANGED');
    expect((await findLegacyBseDefaults(db as never)).plans.filter((p) => p.slug.startsWith('lbd-'))).toHaveLength(0);
  });

  it('an untouched control row keeps every value', async () => {
    const r = await q(sql`SELECT segment, lot_size FROM ipos WHERE slug = 'lbd-cms'`);
    expect(r[0]).toEqual({ segment: 'MAINBOARD', lot_size: 69 });
  });
});
