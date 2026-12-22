import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { findUnverifiedOwnSplits, findChittorgarhSizeWithOpenCritical, blankUnverifiedPair } from '../../scripts/repair-fresh-ofs-unverified';

/**
 * OD-237 repair planner on real Postgres (ipodhan_test). The guard decision is the live fill's own function; this proves
 * the SQL that selects the fill's own pairs and feeds it the issue size, its owner and the open CRITICAL conflict.
 * Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/repair-fresh-ofs-unverified.integration.test.ts
 */
// slug -> [issue size, issue size source (null = no provenance row), open CRITICAL conflict, own pair?, fresh, ofs, locked]
type Fx = [number | null, string | null, boolean, boolean, number, number, boolean];
const FX: Record<string, Fx> = {
  'rfu-kanohar': [10557400000, 'CHITTORGARH', true, true, 3000000000, 7557400000, false],   // Kanohar as stored on prod
  'rfu-cg-size': [9670000000, 'CHITTORGARH', false, true, 6800000000, 2870000000, false],     // Chittorgarh-owned size
  'rfu-cg-witnessed': [9670000000, 'CHITTORGARH', false, true, 6800000000, 2870000000, false], // Chittorgarh size + an NSE witness in the band: verified, kept
  'rfu-cg-exchange-conflict-reading': [9670000000, 'CHITTORGARH', false, true, 6800000000, 2870000000, false], // OD-261: the exchange size sits in a resolved conflict: verified, kept
  'rfu-conflict': [9670000000, 'NSE', true, true, 6800000000, 2870000000, false],             // exchange size, open CRITICAL
  'rfu-nosize': [null, null, false, true, 6800000000, 2870000000, false],
  'rfu-band': [20000000000, 'BSE', false, true, 6800000000, 2870000000, false],               // ratio 0.48
  'rfu-ok-mainboard': [9670000000, 'NSE', false, true, 6800000000, 2870000000, false],       // ratio 1.00, kept
  'rfu-ok-sme': [359300000, 'BSE', false, true, 341300000, 0, false],                          // ratio 0.95, kept
  'rfu-doc-pair': [10557400000, 'CHITTORGARH', true, false, 3000000000, 7557400000, false],   // legs from a document: never ours
  'rfu-locked': [10557400000, 'CHITTORGARH', true, true, 3000000000, 7557400000, true],
};
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (t: ReturnType<typeof sql>) => ((await db.execute(t)) as { rows: any[] }).rows;
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'rfu-%'`);

describe.skipIf(!process.env.DATABASE_URL)('OD-237 repair planner on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    for (const [slug, [size, src, crit, own, fresh, ofs, locked]] of Object.entries(FX)) {
      const rows = await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, issue_size, scraper_locked)
        VALUES (${slug}, ${slug}, 'LISTED', 'IPO', ${size}, ${locked}) RETURNING id`);
      const id = rows[0].id;
      await q(sql`INSERT INTO ipo_details (ipo_id, fresh_issue, ofs_issue, data_source) VALUES (${id}, ${fresh}, ${ofs}, 'CHITTORGARH')`);
      if (src) await q(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, updated_by, witnesses) VALUES (${id}, 'ipos', '', 'issueSize', ${src}::scraper_source, 60, 'seed', ${slug === 'rfu-cg-witnessed' ? JSON.stringify([{ source: 'NSE', value: '9500000000', outcome: 'SUPPLIED', at: '2026-12-16T00:00:00Z' }]) : null}::jsonb)`);
      for (const f of ['freshIssue', 'ofsIssue']) {
        await q(sql`INSERT INTO field_sources (ipo_id, table_name, row_key, field_name, source, confidence, data_lineage, updated_by)
          VALUES (${id}, 'ipo_details', '', ${f}, ${own ? 'CHITTORGARH' : 'DRHP'}::scraper_source, 60,
                  ${JSON.stringify(own ? { method: 'CHITTORGARH_REPORT_82' } : { method: 'FILING_EXTRACTION' })}::jsonb, 'seed')`);
      }
      if (slug === 'rfu-cg-exchange-conflict-reading') {
        await q(sql`INSERT INTO data_conflicts (ipo_id, table_name, row_key, field_name, source1, value1, source2, value2, severity, resolved_at)
          VALUES (${id}, 'ipos', '', 'issueSize', 'CHITTORGARH', ${String(size)}, 'BSE', '9669999964', 'INFO', now())`);
      }
      if (crit) {
        await q(sql`INSERT INTO data_conflicts (ipo_id, table_name, row_key, field_name, source1, value1, source2, value2, severity)
          VALUES (${id}, 'ipos', '', 'issueSize', 'CHITTORGARH', ${String(size)}, 'NSE', '7027688926', 'CRITICAL')`);
      }
    }
  });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('plans exactly the fill\'s own pairs the guard refuses, with the verdict per row', async () => {
    const { refused } = await findUnverifiedOwnSplits(db as never);
    const mine = Object.fromEntries(refused.filter((r) => r.slug.startsWith('rfu-')).map((r) => [r.slug, r.verdict]));
    expect(mine).toEqual({
      // OD-261: its NSE 7,027,688,926 sits in the conflict row, so there IS a reading now; the open CRITICAL still refuses.
      'rfu-kanohar': 'ISSUE_SIZE_CONFLICT',
      'rfu-cg-size': 'ISSUE_SIZE_NOT_VERIFIED',
      'rfu-conflict': 'ISSUE_SIZE_CONFLICT',
      'rfu-nosize': 'NO_ISSUE_SIZE',
      'rfu-band': 'SPLIT_OUTSIDE_ISSUE_SIZE_BAND',
    });
  });
  it('the read-only second class names a Chittorgarh-owned size with an open CRITICAL conflict', async () => {
    const slugs = (await findChittorgarhSizeWithOpenCritical(db as never)).map((r) => r.slug).filter((s) => s.startsWith('rfu-'));
    expect(slugs.sort()).toEqual(['rfu-doc-pair', 'rfu-kanohar', 'rfu-locked']);
  });

  it('apply: blanks a planned pair atomically, retires its provenance, then a second run is a no-op', async () => {
    const { refused } = await findUnverifiedOwnSplits(db as never);
    const k = refused.find((r) => r.slug === 'rfu-kanohar')!;
    expect(await blankUnverifiedPair(db as never, k)).toBe('BLANKED');
    const d = await q(sql`SELECT fresh_issue, ofs_issue FROM ipo_details WHERE ipo_id = ${k.ipoId}::uuid`);
    expect(d[0]).toEqual({ fresh_issue: null, ofs_issue: null });
    expect(await q(sql`SELECT 1 FROM field_sources WHERE ipo_id = ${k.ipoId}::uuid AND table_name = 'ipo_details' AND field_name IN ('freshIssue','ofsIssue')`)).toHaveLength(0);
    expect(await q(sql`SELECT 1 FROM field_sources_retired WHERE ipo_id = ${k.ipoId}::uuid AND field_name IN ('freshIssue','ofsIssue')`)).toHaveLength(2);
    expect(await blankUnverifiedPair(db as never, k)).toBe('CHANGED');
  });

  it('apply: an ADMIN-owned leg is held, nothing is written', async () => {
    const { refused } = await findUnverifiedOwnSplits(db as never);
    const c = refused.find((r) => r.slug === 'rfu-conflict')!;
    await q(sql`UPDATE field_sources SET source = 'ADMIN'::scraper_source WHERE ipo_id = ${c.ipoId}::uuid AND table_name = 'ipo_details' AND field_name = 'freshIssue'`);
    expect(await blankUnverifiedPair(db as never, c)).toBe('HELD');
    const d = await q(sql`SELECT fresh_issue::text AS f FROM ipo_details WHERE ipo_id = ${c.ipoId}::uuid`);
    expect(d[0].f).toBe(c.fresh);
  });
});
