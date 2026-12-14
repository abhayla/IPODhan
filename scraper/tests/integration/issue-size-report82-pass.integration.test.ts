import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { getTestDb, cleanupTestDb } from '../test-utils/db';
import { runIssueSizePass } from '../../src/services/issue-size-report82-pass';

/**
 * OD-181 / OD-187 on real Postgres (ipodhan_test): the daily issue size pass, in process.
 * Run: DATABASE_URL=... npx vitest run -c vitest.integration.config.ts tests/integration/issue-size-report82-pass.integration.test.ts
 */
const COL = 'Total Issue Amount (Incl.Firm reservations) (Rs.cr.)';
const TODAY = '2026-12-13';
const CR = 1e7;
// slug -> [page id, status, listing date, stored crore, source, lineage, reported crore]
type Fx = [string, string, string | null, number, string | null, object | null, number];
const FIXTURES: Record<string, Fx> = {
  'od187-own': ['958301', 'CLOSED', null, 100, 'CHITTORGARH', null, 120],
  'od187-again': ['958302', 'CLOSED', null, 100, 'CHITTORGARH', { tool: 'repair-issue-size-from-report82' }, 110],
  'od187-exchange': ['958303', 'CLOSED', null, 100, 'NSE', null, 120],
  'od187-document': ['958304', 'CLOSED', null, 100, 'DRHP', null, 120],
  'od187-untracked': ['958305', 'CLOSED', null, 100, null, null, 120],
  'od187-listed-new': ['958306', 'LISTED', '2026-12-01', 100, 'CHITTORGARH', null, 120],
  'od187-listed-old': ['958307', 'LISTED', '2026-10-01', 100, 'CHITTORGARH', null, 120],
  'od187-same': ['958308', 'CLOSED', null, 120, 'CHITTORGARH', null, 120],
};
const REPORT = Object.values(FIXTURES).map(([id, , , , , , ref]) => ({
  Company: `<a href="https://www.chittorgarh.com/ipo/x-ipo/${id}/">X IPO</a>`,
  [COL]: String(ref),
}));
let db: Awaited<ReturnType<typeof getTestDb>>;
const q = async (query: ReturnType<typeof sql>) => ((await db.execute(query)) as { rows: Array<Record<string, any>> }).rows;
const size = async () => Object.fromEntries((await q(sql`SELECT slug, issue_size::text AS s FROM ipos WHERE slug LIKE 'od187-%'`)).map((r) => [r.slug, Number(r.s) / CR]));
const cleanup = () => q(sql`DELETE FROM ipos WHERE slug LIKE 'od187-%'`);
const run = (over = {}) => runIssueSizePass({ db: db as never, redis: null, records: REPORT, apply: true, today: TODAY, caller: 'test', includeListed: false, skipSlugs: new Set<string>(), ...over });

describe.skipIf(!process.env.DATABASE_URL)('daily issue size pass (OD-187) on real Postgres', () => {
  beforeAll(async () => {
    db = await getTestDb();
    await cleanup();
    for (const [slug, [pageId, status, listing, stored, source, lineage]] of Object.entries(FIXTURES)) {
      const rows = await q(sql`INSERT INTO ipos (company_name, slug, status, offering_type, issue_size, listing_date, verifier_url)
        VALUES (${slug}, ${slug}, ${status}::ipo_status, 'IPO', ${stored * CR}, ${listing}::date, ${`https://www.chittorgarh.com/ipo/x-ipo/${pageId}/`}) RETURNING id`);
      if (source) {
        await q(sql`INSERT INTO field_sources (ipo_id, table_name, field_name, source, confidence, data_lineage)
          VALUES (${rows[0].id}, 'ipos', 'issueSize', ${source}::scraper_source, 100, ${lineage ? JSON.stringify(lineage) : null}::jsonb)`);
      }
    }
  });
  afterAll(async () => { await cleanup(); await cleanupTestDb(); });

  it('dry run writes nothing', async () => {
    const r = await run({ apply: false });
    expect(r.written).toBe(0);
    expect((await size())['od187-own']).toBe(100);
  });

  it('E1674: a row in the unsafe-link set is neither judged nor written; a missing set throws', async () => {
    const r = await run({ skipSlugs: new Set(Object.keys(FIXTURES)) });
    expect(r.written).toBe(0);
    expect(r.counts.SKIPPED_UNSAFE_LINK).toBe(Object.keys(FIXTURES).length - 2);
    expect((await size())['od187-own']).toBe(100);
    await expect(run({ skipSlugs: undefined })).rejects.toThrow(/skipSlugs is required/);
  });

  it('corrects only Chittorgarh-owned CLOSED figures, again on a later day, and keeps every other source', async () => {
    const r = await run();
    expect(r.writtenSlugs.sort()).toEqual(['od187-again', 'od187-own', 'od187-untracked']);
    const s = await size();
    expect(s['od187-own']).toBe(120);
    expect(s['od187-again']).toBe(110);
    expect(s['od187-untracked']).toBe(120);
    const untracked = await q(sql`SELECT fs.source::text AS source FROM field_sources fs JOIN ipos i ON i.id = fs.ipo_id WHERE i.slug = 'od187-untracked' AND fs.field_name = 'issueSize'`);
    expect(untracked[0]?.source).toBe('CHITTORGARH');
    for (const kept of ['od187-exchange', 'od187-document', 'od187-listed-new', 'od187-listed-old']) expect(s[kept]).toBe(100);
    const prov = await q(sql`SELECT fs.source::text AS source, fs.previous_value AS prev FROM field_sources fs JOIN ipos i ON i.id = fs.ipo_id WHERE i.slug = 'od187-own' AND fs.field_name = 'issueSize'`);
    expect(prov[0].source).toBe('CHITTORGARH');
    expect(Number(prov[0].prev)).toBe(100 * CR);
  });

  it('with the listed flag, a row listed under 30 days ago is corrected and an older one is not', async () => {
    const r = await run({ includeListed: true });
    expect(r.writtenSlugs).toEqual(['od187-listed-new']);
    expect((await size())['od187-listed-old']).toBe(100);
  });

  it('a second run changes nothing', async () => {
    expect((await run({ includeListed: true })).written).toBe(0);
  });
});
